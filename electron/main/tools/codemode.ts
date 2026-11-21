import type { NestedCallOutcome, ToolDeclaration, ToolHost } from './types.js'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import type {
  CodemodeCall,
  CodemodeOutputItem,
  CodemodeResult,
  CodemodeTool,
} from '@earendil-works/pi-codemode'
import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import { codemodeName } from '../../../shared/tools/codemode.js'
import { askUserName } from './ask-user.js'
import { defineTool } from './define.js'
import { pilotUiName } from './pilot-ui.js'
import { toolSearchName } from './tool-search.js'

/**
 * Code mode: one model-visible tool that runs a small JavaScript program where the only capability
 * is calling other tools. The script's own output is what reaches the context; each call it makes
 * goes through the run's gate, so it is budgeted, approved and snapshotted exactly like a call the
 * model sent directly.
 *
 * The heavy part — a QuickJS VM in a worker thread — lives in `@earendil-works/pi-codemode`, which is
 * imported when the tool first runs: nothing about it loads at startup, and a run that never uses
 * the tool never pays for the wasm.
 */

/** Tools a script may not call, and why. Each one is exposed as a stub that says so. */
const notCallable: ReadonlySet<string> = new Set([
  // A script calling itself is recursion the budget cannot see the depth of
  codemodeName,
  // The session has one pause, and a script is already holding the turn that owns it
  askUserName,
  // Loading a tool changes the declaration list mid-turn, which the frozen prefix cannot survive
  toolSearchName,
  // It drives the window the user is looking at, which is not something a batch should do
  pilotUiName,
])

/** A script that allocates past this fails inside the VM instead of taking the app down. */
const memoryLimitBytes = 256 * 1024 * 1024

const defaultMaxOutputTokens = 10_000
/** The same rough ratio the coding agent uses; exact token counts are not the point of a budget. */
const charsPerToken = 4

/** The process-wide pool: two VMs at once, shared by every conversation. */
const maxWorkers = 2
const workerWaitMs = 60_000

let activeWorkers = 0
const workerWaiters: (() => void)[] = []

const admitWorkers = () => {
  while (workerWaiters.length > 0 && activeWorkers < maxWorkers) {
    activeWorkers += 1
    workerWaiters.shift()?.()
  }
}

const releaseWorker = () => {
  activeWorkers = Math.max(0, activeWorkers - 1)
  admitWorkers()
}

/**
 * Waits for a worker slot in arrival order. The wait is bounded and cancellable: a script that
 * cannot start should say so, not hang the turn behind two long-running ones.
 */
const reserveWorker = (signal: AbortSignal, timeoutMs: number) =>
  new Promise<'reserved' | 'aborted' | 'timeout'>((resolve) => {
    if (signal.aborted) {
      resolve('aborted')

      return
    }

    let settled = false
    const finish = (outcome: 'reserved' | 'aborted' | 'timeout') => {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)

      const at = workerWaiters.indexOf(grant)

      if (at >= 0) {
        workerWaiters.splice(at, 1)
      }

      resolve(outcome)
    }

    const grant = () => finish('reserved')
    const onAbort = () => finish('aborted')
    const timer = setTimeout(() => finish('timeout'), timeoutMs)

    workerWaiters.push(grant)
    signal.addEventListener('abort', onAbort, { once: true })
    admitWorkers()
  })

/** A returned value joins the output the same way `text()` does. */
const valueTextOf = (value: unknown) =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))

/**
 * Lays the script's output out so the model can tell the items apart: numbered when there is more
 * than one, `console.*` collected at the end so it does not interrupt what the script chose to show.
 */
const layoutOutput = (items: readonly CodemodeOutputItem[]) => {
  const texts: string[] = []
  const images: { type: 'image'; data: string; mimeType: string }[] = []
  const consoleLines: string[] = []
  const total = items.filter((item) => item.type === 'text' && item.console !== true).length

  for (const item of items) {
    if (item.type === 'image') {
      images.push({ type: 'image', data: item.data, mimeType: item.mimeType })

      continue
    }

    if (item.console === true) {
      consoleLines.push(item.text)

      continue
    }

    texts.push(total > 1 ? `==> text ${texts.length + 1}/${total} <==\n${item.text}` : item.text)
  }

  if (consoleLines.length > 0) {
    texts.push(`<console_output>\n${consoleLines.join('\n')}\n</console_output>`)
  }

  return { text: texts.filter((text) => text !== '').join('\n'), images }
}

const sliceHead = (text: string, units: number) => {
  const end = Math.min(Math.max(units, 0), text.length)
  const code = end > 0 ? text.charCodeAt(end - 1) : 0

  // Never cut a surrogate pair in half: half a character is not text any more
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? end - 1 : end)
}

const sliceTail = (text: string, units: number) => {
  const start = Math.max(0, text.length - Math.max(units, 0))
  const code = text.charCodeAt(start)

  return text.slice(code >= 0xdc00 && code <= 0xdfff ? start + 1 : start)
}

/**
 * Keeps the start and the end of an oversized output. Lines are not the unit: the most common large
 * output is one `JSON.stringify` line, and a line-based truncator would drop all of it.
 */
const clampText = (text: string, maxChars: number) => {
  if (text.length <= maxChars) {
    return text
  }

  const headChars = Math.floor(maxChars / 2)
  const tailChars = maxChars - headChars
  const head = sliceHead(text, headChars)
  const tail = sliceTail(text, tailChars)
  const removed = text.length - head.length - tail.length

  return `${head}\n\n…[${removed} characters truncated]…\n\n${tail}`
}

const callSummaryOf = (calls: readonly CodemodeCall[]) => {
  if (calls.length === 0) {
    return 'No tool calls were made.'
  }

  const count = (status: CodemodeCall['status']) =>
    calls.filter((call) => call.status === status).length
  const parts = [`${count('ok')} ok`]

  if (count('error') > 0) {
    parts.push(`${count('error')} error`)
  }

  if (count('cancelled') > 0) {
    parts.push(`${count('cancelled')} cancelled`)
  }

  return `Tool calls: ${parts.join(', ')}.`
}

const errorHeadOf = (error: Extract<CodemodeResult, { ok: false }>['error']) => {
  if (error.kind === 'script') {
    return error.stack ?? `${error.name ?? 'Error'}: ${error.message}`
  }

  if (error.kind === 'timeout') {
    return `Script timed out: ${error.message}`
  }

  if (error.kind === 'aborted') {
    return `Script aborted: ${error.message}`
  }

  return `Script sandbox failed: ${error.message}`
}

export type FormattedCodemode = {
  text: string
  images: { type: 'image'; data: string; mimeType: string }[]
}

/**
 * What the model reads. Pure on purpose: the boundaries worth testing (one long line, no output, a
 * failure after some output) are all decided here, without starting a worker.
 */
export const formatCodemodeResult = (input: {
  result: CodemodeResult
  wallMs: number
  maxOutputTokens: number
}): FormattedCodemode => {
  const { result, wallMs, maxOutputTokens } = input
  const items: CodemodeOutputItem[] = [...result.output]

  if (result.ok && result.value !== undefined) {
    items.push({ type: 'text', text: valueTextOf(result.value) })
  }

  const { text, images } = layoutOutput(items)
  const seconds = (wallMs / 1000).toFixed(1)
  const header = `${result.ok ? 'Script completed' : 'Script failed'}\nWall time ${seconds} seconds\nOutput:\n`
  const body = result.ok
    ? text
    : [text, `Script error:\n${errorHeadOf(result.error)}\n\n${callSummaryOf(result.calls)}`]
        .filter(Boolean)
        .join('\n\n')

  return {
    text: `${header}${clampText(body, maxOutputTokens * charsPerToken)}`,
    images,
  }
}

/**
 * Every failure the model reads has the same shape as a failed script, so a parse error, a busy
 * worker and a thrown script are not mistaken for different kinds of event.
 */
const failedResult = (message: string, startedAt: number): AgentToolResult<unknown> => {
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1)

  return {
    content: [
      {
        type: 'text',
        text: `Script failed\nWall time ${seconds} seconds\nOutput:\n\nScript error:\n${message}`,
      },
    ],
    details: {},
    isError: true,
  }
}

/** A worker can outlive the result on some hosts; waiting for it forever would keep the slot busy. */
const closeTimeoutMs = 5_000

const closeWithin = (sandbox: { close: () => Promise<void> } | undefined, timeoutMs: number) => {
  if (!sandbox) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)

    // A timer kept alive after the call would hold the event loop open for no reason
    timer.unref()

    void sandbox
      .close()
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer)
        resolve()
      })
  })
}

/** The value a script receives for one call, before the sandbox's own JSON round trip. */
const scriptValueOf = (declaration: ToolDeclaration, outcome: NestedCallOutcome): unknown => {
  if (declaration.outputSchema && outcome.structured !== undefined) {
    // An error result may still carry a structured value, which is what MCP servers do
    return outcome.structured
  }

  if (outcome.isError) {
    throw new Error(outcome.output || `Tool "${declaration.name}" failed`)
  }

  if (outcome.images?.length) {
    return {
      text: outcome.output,
      images: outcome.images.map((image) => ({
        type: 'image',
        data: image.data,
        mimeType: image.mimeType,
      })),
    }
  }

  return outcome.output
}

const typesOf = (declaration: ToolDeclaration) => {
  const inputSchema = declaration.parameters as Record<string, unknown> | undefined
  const outputSchema = declaration.outputSchema as Record<string, unknown> | undefined

  return { inputSchema, outputSchema }
}

/**
 * Rendering a declaration is not free, and a run makes the same declarations on every codemode
 * call. The input schema object is stable for a tool's lifetime, so it makes a safe cache key: a
 * server that reconnects, or a tool that is rebuilt, brings a new one.
 */
const samples = new WeakMap<object, string>()

const sampleOf = (
  declaration: ToolDeclaration,
  render: (tool: {
    name: string
    description: string
    inputSchema?: Record<string, unknown>
    outputSchema?: Record<string, unknown>
  }) => string,
) => {
  const key = declaration.parameters as unknown as object | undefined
  const cached = key ? samples.get(key) : undefined

  if (cached !== undefined) {
    return cached
  }

  const { inputSchema, outputSchema } = typesOf(declaration)
  const sample = render({
    name: declaration.name,
    description: declaration.description,
    inputSchema,
    outputSchema,
  })

  if (key) {
    samples.set(key, sample)
  }

  return sample
}

export const codemodeModule = defineTool({
  name: codemodeName,
  label: 'Code mode',
  group: 'chat',
  defaultMode: 'off',
  description: [
    'Run JavaScript that calls other tools, and get back only what the script prints or returns. Use it to run independent calls together (Promise.all / Promise.allSettled), to chain calls whose arguments come from earlier results, or to cut a large result down before it reaches you.',
    '',
    'The code is the body of an async function: top-level await and return work.',
    '- `await tools.<name>(args)` calls any tool declared in this request or listed under <deferred-tools>, with the arguments that tool takes. A name that is not a valid identifier is written with `_` (`my-tool` → `tools.my_tool`) or as `tools["my-tool"]`.',
    "- A call resolves to the tool's text output, to an object for a tool whose signature names a result type, or to `{ text, images }` when the tool returned pictures. A failed, refused or denied call rejects with an Error that carries the reason. Show a picture with `image(result.images[0])`.",
    "- `ALL_TOOLS` lists every callable tool as { name, description }; the description ends with the tool's TypeScript signature.",
    '- `text(value)` and `console.log(...)` add to the output; a returned value is added as JSON. Only the output reaches you, not the results of the calls.',
    '- Not callable from a script: ask_user, tool_search, pilot_ui and codemode; calling one rejects with an error that says so. There is no fetch, require, process, timer or file system; reach everything through tools.',
    "- Every call passes the same permission checks as a direct call and counts against this reply's tool-call budget; a call over the budget rejects. At most two scripts run at once in the whole app, so a third one waits for a worker.",
    '- An optional first line `// @options: {"timeout_ms": 60000, "max_output_tokens": 4000}` sets a deadline and an output budget. There is no deadline by default; output is capped at 10000 tokens (about 40000 characters), keeping its start and end.',
  ].join('\n'),
  guideline:
    "Prefer codemode when a step needs several tool calls whose results only feed later calls, or when you need only part of a large result. Do not use it to run explore or advisor in bulk: those spend model tokens that this reply's tool budget does not count.",
  schema: z.strictObject({ code: z.string().min(1) }),
  execute: async ({ code }, host: ToolHost, { signal, toolCallId }) => {
    const startedAt = performance.now()

    if (!host.callTool || !host.callable) {
      return failedResult('codemode runs only inside a conversation', startedAt)
    }

    const codemode = await import('@earendil-works/pi-codemode')
    let parsed: ReturnType<typeof codemode.parseCodemodeSource>

    try {
      parsed = codemode.parseCodemodeSource(code)
    } catch (error) {
      return failedResult(messageOf(error), startedAt)
    }

    const abort = signal ?? new AbortController().signal
    const deadline = parsed.options.timeoutMs ?? Number.POSITIVE_INFINITY
    const maxOutputTokens = parsed.options.maxOutputTokens ?? defaultMaxOutputTokens

    const declarations = host.callable()
    const tools: CodemodeTool[] = declarations.map((declaration) => {
      const { inputSchema, outputSchema } = typesOf(declaration)
      const blocked = notCallable.has(declaration.name)

      return {
        name: declaration.name,
        description: blocked
          ? `${declaration.description}\n\nNot callable from a script.`
          : sampleOf(declaration, codemode.renderToolSample),
        inputSchema,
        outputSchema,
        execute: async (args, context) => {
          if (blocked) {
            throw new Error(`"${declaration.name}" cannot be called from a script`)
          }

          const outcome = await host.callTool?.({
            parentId: toolCallId,
            parentTool: codemodeName,
            name: declaration.name,
            args,
            signal: context.signal,
          })

          if (!outcome) {
            throw new Error('codemode runs only inside a conversation')
          }

          return scriptValueOf(declaration, outcome)
        },
      }
    })

    const admission = await reserveWorker(abort, Math.min(deadline, workerWaitMs))

    if (admission !== 'reserved') {
      return failedResult(
        admission === 'aborted'
          ? 'Script aborted before it started.'
          : `No code sandbox became free within ${workerWaitMs / 1000} seconds. ${maxWorkers} scripts are already running, possibly in other conversations; retry when they finish.`,
        startedAt,
      )
    }

    const waitedMs = performance.now() - startedAt
    // The slot is released by the worker's exit once the sandbox takes this callback over; until
    // then this flag says the reservation is still ours to give back.
    let reserved = true
    let released = false
    const releaseOnce = () => {
      if (released) {
        return
      }

      released = true
      releaseWorker()
    }

    let sandbox: InstanceType<typeof codemode.CodemodeSandbox> | undefined

    try {
      sandbox = new codemode.CodemodeSandbox({
        tools,
        // The sandbox default is five minutes; the product's default is the stop button
        timeoutMs: Math.max(1, deadline - waitedMs),
        memoryLimitBytes,
        acquireWorker: () => {
          if (!reserved) {
            throw new Error('the script already settled')
          }

          reserved = false

          return releaseOnce
        },
      })

      const result = await sandbox.execute(parsed.code, { signal: abort })
      const formatted = formatCodemodeResult({
        result,
        wallMs: performance.now() - startedAt,
        maxOutputTokens,
      })

      return {
        content: [
          { type: 'text' as const, text: formatted.text },
          ...formatted.images.map((image) => ({
            type: 'image' as const,
            data: image.data,
            mimeType: image.mimeType,
          })),
        ],
        details: {},
        ...(result.ok ? {} : { isError: true }),
      }
    } finally {
      await closeWithin(sandbox, closeTimeoutMs)
      releaseOnce()
    }
  },
})
