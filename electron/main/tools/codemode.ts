import type { NestedCallOutcome, ToolDeclaration, ToolHost } from './types.js'
import type { AgentToolResult } from '@earendil-works/pi-agent-core'
import type {
  CodemodeCall,
  CodemodeOutputItem,
  CodemodeResult,
  CodemodeTool,
} from '@earendil-works/pi-codemode'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as z from 'zod'
import { messageOf } from '../../../shared/core/guards.js'
import { codemodeName } from '../../../shared/tools/codemode.js'
import { workerName } from '../../../shared/tools/worker.js'
import { maxToolResultChars } from '../chat-prune.js'
import { askUserName } from './ask-user.js'
import { codemodeTypesOf, createDiscovery } from './codemode-discovery.js'
import { defineTool } from './define.js'
import { pilotUiName } from './pilot-ui.js'
import { toolSearchName } from './tool-search.js'
import { isCallableBy } from './types.js'

/**
 * Code mode: one model-visible tool that runs a small JavaScript program whose only capability is
 * calling other tools. Each call goes through the run's gate, so it is budgeted, approved and
 * snapshotted like a direct call; the QuickJS VM is imported on first use.
 */

/** Tools omitted from the sandbox, and why. */
const notCallable: ReadonlySet<string> = new Set([
  // A script calling itself is recursion the budget cannot see the depth of
  codemodeName,
  // The session has one pause, and a script is already holding the turn that owns it
  askUserName,
  // Loading a tool changes the declaration list mid-turn, which the frozen prefix cannot survive
  toolSearchName,
  // It drives the window the user is looking at, which is not something a batch should do
  pilotUiName,
  // Parallel worker calls inside a script can deadlock the shared nested-call concurrency limiter
  workerName,
])

export const isCodemodeCallable = (declaration: ToolDeclaration): boolean =>
  !notCallable.has(declaration.name) && isCallableBy(declaration.callers, 'tools')

/** A script that allocates past this fails inside the VM instead of taking the app down. */
const memoryLimitBytes = 256 * 1024 * 1024

const defaultTimeoutMs = 300_000
const defaultMaxOutputTokens = 10_000
/** The same rough ratio the coding agent uses; exact token counts are not the point of a budget. */
const charsPerToken = 4
/** Leaves headroom for the codemode header so outer `capToolOutput` does not double-truncate. */
const maxAllowedOutputTokens = Math.floor((maxToolResultChars - 2_000) / charsPerToken)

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
 * Waits for a worker slot in arrival order. Bounded and cancellable: a script that cannot start says
 * so instead of hanging the turn behind two long-running ones.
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

/** Worker threads cannot load ESM scripts from inside app.asar, so packaged runs use the unpacked copy. */
export const unpackedAsarUrl = (url: string) => {
  const filePath = fileURLToPath(url)

  return pathToFileURL(filePath.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked'))
}

const codemodeWorkerUrl = () =>
  unpackedAsarUrl(import.meta.resolve('@earendil-works/pi-codemode/worker'))

/**
 * Pauseable execution deadline: stops ticking while a nested call is parked on a user approval
 * card so reading the prompt never burns the script's timeout.
 */
export const createScriptDeadline = (limitMs: number, parent: AbortSignal) => {
  const controller = new AbortController()
  let remaining = limitMs
  let startedAt = 0
  let paused = 0
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const onParentAbort = () => {
    clearTimeout(timer)
    timer = undefined
    controller.abort(parent.reason)
  }

  const arm = () => {
    if (!Number.isFinite(remaining) || paused > 0 || controller.signal.aborted) {
      return
    }

    startedAt = performance.now()
    timer = setTimeout(
      () => {
        timer = undefined
        timedOut = true
        controller.abort(new Error(`Execution timed out after ${limitMs} ms`))
      },
      Math.max(1, remaining),
    )
    timer.unref()
  }

  if (parent.aborted) {
    controller.abort(parent.reason)
  } else {
    parent.addEventListener('abort', onParentAbort, { once: true })
    arm()
  }

  return {
    signal: controller.signal,
    get timedOut() {
      return timedOut
    },
    pause: () => {
      if (!Number.isFinite(remaining) || controller.signal.aborted) {
        return
      }

      if (paused === 0 && timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
        remaining = Math.max(1, remaining - (performance.now() - startedAt))
      }

      paused += 1
    },
    resume: () => {
      if (paused === 0) {
        return
      }

      paused -= 1

      if (paused === 0) {
        arm()
      }
    },
    dispose: () => {
      clearTimeout(timer)
      timer = undefined
      parent.removeEventListener('abort', onParentAbort)
    },
  }
}

// QuickJS serializes the return value before the host sees it. Error.message is non-enumerable,
// so a returned allSettled rejection would otherwise arrive as an empty object.
const scriptBody = (code: string) => `return (async () => {${code}
})().then(value => {
  if (value === null || typeof value !== 'object') return value
  return JSON.stringify(value, (_, item) =>
    item instanceof Error ? { ...item, name: item.name, message: item.message } : item
  )
})`

/** A returned value joins the output the same way `text()` does. */
const valueTextOf = (value: unknown) =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))

/**
 * Numbered when there is more than one item, `console.*` collected at the end so it cannot interrupt
 * what the script chose to show.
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
 * output is one `JSON.stringify` line.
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

type FormattedCodemode = {
  isError: boolean
  text: string
  images: { type: 'image'; data: string; mimeType: string }[]
}

/** Pure on purpose: the boundaries worth testing are decided here, without starting a worker. */
const formatCodemodeResult = (input: {
  result: CodemodeResult
  hint: string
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
  const cancelled = result.calls.filter((call) => call.status === 'cancelled')
  const incomplete = result.ok && cancelled.length > 0
  const isError = !result.ok || incomplete
  const status = isError ? 'Script failed' : 'Script completed'
  const warning = incomplete
    ? `Unfinished calls cancelled: ${[...new Set(cancelled.map((call) => call.name))].join(', ')}. Await every call and check for side effects before retrying.\n`
    : ''
  const summary =
    isError || result.calls.some((call) => call.status === 'error')
      ? `${callSummaryOf(result.calls)}\n`
      : ''
  const header = `${status}\nWall time ${seconds} seconds\n${summary}${warning}Output:\n`
  const body = result.ok
    ? text
    : [text, `Script error:\n${errorHeadOf(result.error)}${input.hint}`]
        .filter(Boolean)
        .join('\n\n')

  return {
    isError,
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

const closeWithin = (
  sandbox: { close: () => Promise<void> } | undefined,
  workerExited: Promise<void> | undefined,
  timeoutMs: number,
) => {
  if (!sandbox && !workerExited) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)

    // A timer kept alive after the call would hold the event loop open for no reason
    timer.unref()

    void Promise.all([
      sandbox?.close().catch(() => undefined),
      workerExited?.catch(() => undefined),
    ]).finally(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/** The value a script receives for one call, before the sandbox's own JSON round trip. */
export const scriptValueOf = (
  declaration: ToolDeclaration,
  outcome: NestedCallOutcome,
): unknown => {
  if (outcome.isError) {
    // Schema-declared tools returning structured payloads (e.g. bash nonzero exit) resolve so
    // scripts can inspect exit_code/output; denied, aborted, and throwing calls carry none.
    if (declaration.outputSchema && outcome.structured !== undefined) {
      return outcome.structured
    }

    const structuredError = outcome.structured !== undefined ? valueTextOf(outcome.structured) : ''

    throw new Error(outcome.output || structuredError || `Tool "${declaration.name}" failed`)
  }

  if (declaration.outputSchema && outcome.structured !== undefined) {
    return outcome.structured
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

const formatSeconds = (ms: number) => (ms % 1000 === 0 ? String(ms / 1000) : (ms / 1000).toFixed(1))

export const codemodeModule = defineTool({
  name: codemodeName,
  label: 'Code mode',
  group: 'chat',
  defaultMode: 'off',
  callers: ['model'],
  guideline:
    'Use codemode to chain dependent calls or filter large results. Prefer direct tools for single operations and dedicated file tools over shell commands.',
  description: [
    'Run an async JavaScript body to chain tools or filter results. No direct filesystem, network, imports or timers.',
    '- Call known tools directly: `await tools[name](args)`. Deferred tools, script-only tools, and connecting MCP namespaces work too. Each call uses normal permissions and budget; `tools.bash()` resolves to `{ output, truncated, exit_code, wall_time_seconds }` even for nonzero exit codes.',
    '- Before first use of unfamiliar tools, `return await api(...)` shows APIs: a namespace, tool names, or `{ query, namespace? }`. `searchTools(query)`, `describeTool(name | [names])`, `describeNamespace(name)` and `listTools()` are also available.',
    '- Use `await store(key, value)` / `await load(key)` to persist small JSON values across scripts in this conversation (forked sessions inherit snapshots).',
    '- Use `models.getModelsOfType(type, provider?)`, `models.getAvailableOfType(type, provider?)`, `models.getModelOfType(type, provider, id)`, `models.classify(model, context)` and `models.generateImages(model, context)` (max 4 concurrent calls).',
    '- Await every call. Use Promise.allSettled for independent reads; serialize dependent calls and overlapping writes. Never batch explore or advisor.',
    '- Return or print only relevant results with return, text(value) or console.log. For pictures use image(result.images[0]).',
    `- Unavailable: ${[...notCallable].join(', ')}.`,
    `- Optional first line: \`// @options: {"timeout_ms": 60000, "max_output_tokens": 4000}\`. Default deadline: ${defaultTimeoutMs} ms excluding approval waits. Output defaults to ${defaultMaxOutputTokens} tokens, capped at ${maxAllowedOutputTokens}, keeping its start and end.`,
  ].join('\n'),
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
    const deadlineMs = parsed.options.timeoutMs ?? defaultTimeoutMs
    const maxOutputTokens = Math.min(
      parsed.options.maxOutputTokens ?? defaultMaxOutputTokens,
      maxAllowedOutputTokens,
    )

    const waitLimitMs = Math.min(deadlineMs, workerWaitMs)
    const admission = await reserveWorker(abort, waitLimitMs)

    if (admission !== 'reserved') {
      return failedResult(
        admission === 'aborted'
          ? 'Script aborted before it started.'
          : `No code sandbox became free within ${formatSeconds(waitLimitMs)} seconds. ${maxWorkers} scripts are already running, possibly in other conversations; retry when they finish.`,
        startedAt,
      )
    }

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
    let workerExited: Promise<void> | undefined
    let deadline: ReturnType<typeof createScriptDeadline> | undefined

    try {
      const waitedMs = performance.now() - startedAt
      const scriptDeadline = createScriptDeadline(Math.max(1, deadlineMs - waitedMs), abort)
      deadline = scriptDeadline

      const declarations = host.callable().filter(isCodemodeCallable)
      const tools: CodemodeTool[] = declarations.map((declaration) => {
        const { inputSchema, outputSchema } = codemodeTypesOf(declaration)

        return {
          name: declaration.name,
          description: declaration.description,
          inputSchema,
          outputSchema,
          execute: async (args, context) => {
            const outcome = await host.callTool?.({
              parentId: toolCallId,
              parentTool: codemodeName,
              name: declaration.name,
              args,
              signal: context.signal,
              onApprovalWait: (waiting) => {
                if (waiting) {
                  scriptDeadline.pause()
                } else {
                  scriptDeadline.resume()
                }
              },
            })

            if (!outcome) {
              throw new Error('codemode runs only inside a conversation')
            }

            if (outcome.isError && outcome.output.startsWith('Invalid arguments for tool ')) {
              throw new Error(
                `${outcome.output}\nSignature: ${codemode.renderToolSignature({ name: declaration.name, inputSchema })}`,
              )
            }

            return scriptValueOf(declaration, outcome)
          },
        }
      })

      const pendingEntries = host.pendingMcp?.() ?? []
      const pendingByNamespace = new Map(pendingEntries.map((entry) => [entry.namespace, entry]))
      const pendingNamespaces = pendingEntries.map((entry) => entry.namespace)
      const discovery = createDiscovery(tools, codemode, pendingNamespaces)
      const modelGlobals = host.codemodeModels?.() ?? []
      const initialStore = host.codemodeStore?.read()

      sandbox = new codemode.CodemodeSandbox({
        tools,
        globals: [...discovery.globals, ...modelGlobals],
        // Deadline is enforced by `scriptDeadline` so approval waits do not count against `timeout_ms`
        timeoutMs: Number.POSITIVE_INFINITY,
        memoryLimitBytes,
        workerUrl: codemodeWorkerUrl(),
        acquireWorker: () => {
          if (!reserved) {
            throw new Error('the script already settled')
          }

          reserved = false

          return releaseOnce
        },
        onWorkerStarted: (exited) => {
          workerExited = exited
        },
      })

      const raw = await sandbox.execute(scriptBody(parsed.code), {
        signal: scriptDeadline.signal,
        ...(initialStore ? { store: initialStore } : {}),
        ...(pendingNamespaces.length > 0
          ? {
              pendingNamespaces,
              executePending: async (name, args, context) => {
                const ns = codemode.pendingNamespaceOf(name, pendingNamespaces)
                const pending = ns ? pendingByNamespace.get(ns) : undefined

                if (!pending || !host.resolvePendingMcpTool) {
                  throw new Error(`Tool "${name}" is not available.`)
                }

                scriptDeadline.pause()
                let resolvedTool

                try {
                  resolvedTool = await host.resolvePendingMcpTool(
                    pending.serverId,
                    name,
                    context.signal,
                    60_000,
                  )
                } finally {
                  scriptDeadline.resume()
                }

                const outcome = await host.callTool?.({
                  parentId: toolCallId,
                  parentTool: codemodeName,
                  name: resolvedTool.name,
                  args,
                  signal: context.signal,
                  tool: resolvedTool,
                  onApprovalWait: (waiting) => {
                    if (waiting) {
                      scriptDeadline.pause()
                    } else {
                      scriptDeadline.resume()
                    }
                  },
                })

                if (!outcome) {
                  throw new Error('codemode runs only inside a conversation')
                }

                if (outcome.isError && outcome.output.startsWith('Invalid arguments for tool ')) {
                  throw new Error(
                    `${outcome.output}\nSignature: ${codemode.renderToolSignature({ name: resolvedTool.name, inputSchema: resolvedTool.parameters as Record<string, unknown> })}`,
                  )
                }

                return scriptValueOf(resolvedTool, outcome)
              },
            }
          : {}),
      })

      if (
        raw.ok &&
        host.codemodeStore &&
        (Object.keys(raw.storeWrites.set).length > 0 || raw.storeWrites.delete.length > 0)
      ) {
        host.codemodeStore.apply(raw.storeWrites)
      }
      const result: CodemodeResult =
        !raw.ok && raw.error.kind === 'aborted' && scriptDeadline.timedOut
          ? {
              ...raw,
              error: {
                kind: 'timeout',
                message: `Execution timed out after ${deadlineMs} ms`,
              },
            }
          : raw
      const formatted = formatCodemodeResult({
        result,
        hint: result.ok ? '' : discovery.hint(result.error.message),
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
        ...(formatted.isError ? { isError: true } : {}),
      }
    } catch (error) {
      return failedResult(messageOf(error), startedAt)
    } finally {
      deadline?.dispose()
      await closeWithin(sandbox, workerExited, closeTimeoutMs)
      releaseOnce()
    }
  },
})
