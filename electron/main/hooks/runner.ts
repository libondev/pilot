import type { HookEvent, HookInput, HookResult, HookStatus } from '../../../shared/hooks/types.js'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import process from 'node:process'
import { AppError } from '../../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../../shared/core/guards.js'
import { expandPlaceholders, hookVarsOf, type HookVars } from '../../../shared/hooks/paths.js'
import { capOutput, parseStdout } from '../../../shared/hooks/protocol.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { readSettings } from '../../../shared/settings/settings.js'
import { callHookTool, whenMcpServerReady } from '../mcp/manager.js'
import { runExplore } from '../subagent.js'
import { hookModel } from './model.js'

export type RunContext = {
  signal: AbortSignal
  cwd: string
  env?: Record<string, string>
  background?: boolean
}

const children = new Set<ChildProcess>()

const forceKill = (child: ChildProcess) => {
  if (!child.pid) {
    child.kill('SIGKILL')
    return
  }

  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {})
    return
  }

  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}

const killChild = (child: ChildProcess) => {
  if (!child.pid) {
    child.kill()
    return
  }

  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {})
    return
  }

  const pid = child.pid

  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    child.kill()
  }

  // SIGTERM can be ignored; the escalation must not keep the process alive on its own
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      forceKill(child)
    }
  }, 800).unref()
}

export const killHookChildren = () => {
  for (const child of children) {
    killChild(child)
  }
}

const defaultTimeout = (event: HookEvent, type: string): number => {
  if (type === 'prompt') {
    return 30
  }

  if (type === 'agent') {
    return 60
  }

  return event === 'UserPromptSubmit' ? 30 : 600
}

const plainTextEvents = new Set<HookEvent>([
  'UserPromptSubmit',
  'UserPromptExpansion',
  'SessionStart',
  'PostModelSwitch',
  'PreCompact',
])

const allowedEnv = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'TEMP', 'TMP', 'COMSPEC']

const baseEnv = (extra: Record<string, string> | undefined): NodeJS.ProcessEnv => {
  const env: Record<string, string | undefined> = {}

  for (const key of allowedEnv) {
    const value = process.env[key]

    if (value !== undefined) {
      env[key] = value
    }
  }

  if (process.env.PILOT_HOME) {
    env.PILOT_HOME = process.env.PILOT_HOME
  }

  return { ...env, ...extra } as NodeJS.ProcessEnv
}

const appendLimited = (previous: string, chunk: Buffer, limit = 1024 * 1024) => {
  const room = Math.max(0, limit - previous.length)
  return room ? previous + chunk.toString('utf8').slice(0, room) : previous
}

const statusFor = (
  state: {
    exitCode?: number | null
    parseError?: string
    timedOut?: boolean
    aborted?: boolean
    /** The handler itself failed before producing a result: spawn error, network error, tool error. */
    failure?: boolean
  },
  onFailure: 'continue' | 'block' | undefined,
): HookStatus => {
  if (state.aborted) {
    return 'error'
  }

  if (state.exitCode === 2) {
    return 'blocked'
  }

  // A null code is a process that died without a status; only handlers that have no exit code at
  // all (http, mcp, model) leave it undefined and count as success
  const code = state.exitCode === null ? -1 : (state.exitCode ?? 0)
  const failed =
    state.timedOut === true || state.failure === true || Boolean(state.parseError) || code !== 0

  if (!failed) {
    return 'ok'
  }

  if (onFailure === 'block') {
    return 'blocked'
  }

  return state.timedOut ? 'timeout' : 'error'
}

const resultOf = (
  id: string,
  source: HookResult['source'],
  handler: HookResult['handler'],
  status: HookStatus,
  startedAt: number,
  values: {
    exitCode?: number
    stdout?: string
    stderr?: string
    error?: string
    output?: HookResult['output']
  },
): HookResult => ({
  id,
  source,
  handler,
  status,
  durationMs: Math.round(performance.now() - startedAt),
  ...values,
})

const windowsScriptShell = (command: string) =>
  process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)

const windowsBash = [
  'C:\\Program Files\\Git\\bin\\bash.exe',
  'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
]
let cachedBash: string | null | undefined

/** The shell a `command` handler runs in, resolved once per process. */
const resolveShell = (declared: 'bash' | 'powershell' | 'cmd' | undefined) => {
  if (declared === 'powershell') {
    return process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
  }

  if (declared === 'bash') {
    return 'bash'
  }

  if (declared === 'cmd') {
    return process.platform === 'win32' ? 'cmd.exe' : undefined
  }

  if (process.platform !== 'win32') {
    return undefined
  }

  // The reference behaviour is a POSIX shell, so a Windows install uses Git Bash when it has one and
  // falls back to PowerShell rather than silently running cmd syntax
  if (cachedBash === undefined) {
    const shell = process.env.SHELL
    cachedBash =
      windowsBash.find((path) => existsSync(path)) ??
      (shell && /bash/i.test(shell) && existsSync(shell) ? shell : null)
  }

  return cachedBash ?? 'powershell.exe'
}

const quoteWindowsArg = (arg: string) =>
  /^[\w./:=@\\-]+$/.test(arg) ? arg : `"${arg.replaceAll('"', '""')}"`

const runCommand = async (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'command' }>,
  source: HookResult['source'],
  ctx: RunContext,
): Promise<HookResult> => {
  const id = randomUUID()
  const startedAt = performance.now()
  const vars = hookVarsOf(input, ctx.cwd)
  const hasArgs = handler.args !== undefined
  const shell = resolveShell(handler.shell)
  const scriptShell = windowsScriptShell(handler.command)
  const command = expandPlaceholders(
    scriptShell && hasArgs
      ? `${handler.command} ${(handler.args ?? []).map(quoteWindowsArg).join(' ')}`
      : handler.command,
    vars,
  )
  const args =
    scriptShell && hasArgs
      ? []
      : hasArgs
        ? (handler.args ?? []).map((arg) => expandPlaceholders(arg, vars))
        : []
  const envFile = input.PILOT_HOOK_ENV_FILE
  const options: SpawnOptions = {
    cwd: ctx.cwd,
    // The hook's own env file sits between the inherited base and the paths Pilot guarantees
    env: {
      ...baseEnv(ctx.env),
      ...vars,
      ...(typeof envFile === 'string' ? { PILOT_HOOK_ENV_FILE: envFile } : {}),
    },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    // A .cmd/.bat file is only runnable by cmd.exe, whatever shell the handler prefers
    shell: scriptShell ? true : hasArgs ? false : (shell ?? true),
  }
  let child: ChildProcess

  try {
    child = spawn(command, args, options)
  } catch (error) {
    // A missing cwd or an unusable executable throws here rather than emitting `error`
    return resultOf(
      id,
      source,
      handler,
      statusFor({ failure: true }, handler.onFailure),
      startedAt,
      { error: messageOf(error) },
    )
  }

  children.add(child)

  let stdout = ''
  let stderr = ''
  let timedOut = false
  let aborted = false
  let spawnError: string | undefined
  const timeoutMs = (handler.timeout ?? defaultTimeout(input.hook_event_name, 'command')) * 1000
  const timer = ctx.background
    ? undefined
    : setTimeout(() => {
        timedOut = true
        killChild(child)
      }, timeoutMs)
  const onAbort = () => {
    aborted = true
    killChild(child)
  }

  // A signal aborted before this point never fires its listener: honour the state as well as the event
  if (ctx.signal.aborted) {
    onAbort()
  } else {
    ctx.signal.addEventListener('abort', onAbort, { once: true })
  }

  child.stdout?.on('data', (chunk: unknown) => {
    stdout = appendLimited(stdout, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  })
  child.stderr?.on('data', (chunk: unknown) => {
    stderr = appendLimited(stderr, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  })
  child.on('error', (error: Error) => {
    spawnError = error.message
  })

  const closePromise = new Promise<number | null>((resolve) => {
    child.on('close', resolve)
  })
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  // A kill that never lands must not hold a tool call open: give the process a fixed grace and then
  // report the timeout regardless of whether `close` ever arrives
  const exitCode = ctx.background
    ? await closePromise
    : await Promise.race([
        closePromise,
        new Promise<number | null>((resolve) => {
          graceTimer = setTimeout(() => {
            timedOut = true
            forceKill(child)
            resolve(null)
          }, timeoutMs + 3000)
        }),
      ])

  if (graceTimer) {
    clearTimeout(graceTimer)
  }

  if (timer) {
    clearTimeout(timer)
  }
  ctx.signal.removeEventListener('abort', onAbort)
  children.delete(child)

  const parsed = parseStdout(stdout, input.hook_event_name)
  const output =
    parsed.output ??
    (parsed.plainText && plainTextEvents.has(input.hook_event_name)
      ? {
          hookSpecificOutput: {
            hookEventName: input.hook_event_name,
            additionalContext: parsed.plainText,
          },
        }
      : undefined)
  const status = statusFor(
    {
      exitCode,
      ...(parsed.error ? { parseError: parsed.error } : {}),
      timedOut,
      aborted,
      ...(spawnError !== undefined ? { failure: true } : {}),
    },
    handler.onFailure,
  )
  const cappedOut = capOutput(stdout)
  const cappedErr = capOutput(stderr)

  return resultOf(id, source, handler, status, startedAt, {
    ...(exitCode !== null ? { exitCode } : {}),
    stdout: cappedOut.text,
    stderr: cappedErr.text,
    ...(spawnError ? { error: spawnError } : {}),
    ...(timedOut ? { error: `timed out after ${timeoutMs}ms` } : {}),
    ...(parsed.error ? { error: parsed.error } : {}),
    ...(output ? { output } : {}),
  })
}

const runHttp = async (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'http' }>,
  source: HookResult['source'],
  ctx: RunContext,
): Promise<HookResult> => {
  const id = randomUUID()
  const startedAt = performance.now()
  const timeoutMs = (handler.timeout ?? defaultTimeout(input.hook_event_name, 'http')) * 1000
  const signal = ctx.background
    ? ctx.signal
    : AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])

  try {
    const settings = readSettings()
    const urls = settings[settingsKeys.hooks.allowedHttpHookUrls]
    const allowedUrls = Array.isArray(urls)
      ? urls.filter((url): url is string => typeof url === 'string')
      : []
    // Expanded before the allowlist check, so a placeholder cannot be used to reach another host
    const url = expandPlaceholders(handler.url, hookVarsOf(input, ctx.cwd))

    if (allowedUrls.length && !allowedUrls.includes(url)) {
      return resultOf(id, source, handler, 'blocked', startedAt, {
        error: new AppError('hooks.http.urlNotAllowed').message,
      })
    }

    const globals = settings[settingsKeys.hooks.httpHookAllowedEnvVars]
    const allowedEnv = new Set([
      ...(Array.isArray(globals)
        ? globals.filter((name): name is string => typeof name === 'string')
        : []),
      ...(handler.allowedEnvVars ?? []),
    ])
    const headers = Object.fromEntries(
      Object.entries(handler.headers ?? {}).map(([name, value]) => [
        name,
        value.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (match, variable: string) => {
          if (!allowedEnv.has(variable)) {
            return ''
          }
          return process.env[variable] ?? ''
        }),
      ]),
    )
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(input),
      signal,
    })
    const text = capOutput(await response.text())
    const parsed = response.ok
      ? parseStdout(text.text, input.hook_event_name)
      : { error: `HTTP ${response.status}` }
    const status = statusFor(
      {
        exitCode: response.ok ? 0 : 1,
        ...('error' in parsed && parsed.error ? { parseError: parsed.error } : {}),
      },
      handler.onFailure,
    )

    return resultOf(id, source, handler, status, startedAt, {
      exitCode: response.status,
      stdout: text.text,
      ...('error' in parsed && parsed.error ? { error: parsed.error } : {}),
      ...('output' in parsed && parsed.output ? { output: parsed.output } : {}),
    })
  } catch (error) {
    // A timeout is a failure like any other: `onFailure: block` has to see it, not just `continue`
    const timedOut = signal.aborted && !ctx.signal.aborted

    return resultOf(
      id,
      source,
      handler,
      statusFor({ timedOut, aborted: ctx.signal.aborted, failure: true }, handler.onFailure),
      startedAt,
      {
        error: error instanceof Error ? error.message : String(error),
      },
    )
  }
}

const interpolate = (value: unknown, input: HookInput, vars: HookVars): unknown => {
  if (typeof value === 'string') {
    return value.replace(/\$\{([^}]+)\}/g, (_match, path: string) => {
      // A known path name wins over an input field of the same name
      if (path in vars) {
        return (vars as Record<string, string>)[path]!
      }

      let current: unknown = input

      for (const part of path.split('.')) {
        if (!isRecord(current)) {
          return ''
        }
        current = current[part]
      }

      return typeof current === 'string' ? current : JSON.stringify(current ?? '')
    })
  }

  if (Array.isArray(value)) {
    return value.map((entry) => interpolate(entry, input, vars))
  }

  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, interpolate(entry, input, vars)]),
    )
  }

  return value
}

const runMcpTool = async (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'mcp_tool' }>,
  source: HookResult['source'],
  ctx: RunContext,
): Promise<HookResult> => {
  const id = randomUUID()
  const startedAt = performance.now()
  const timeoutMs = (handler.timeout ?? defaultTimeout(input.hook_event_name, 'mcp_tool')) * 1000
  const signal = ctx.background
    ? ctx.signal
    : AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])

  try {
    await whenMcpServerReady(handler.server, 15_000, signal)
    const result = await callHookTool(
      handler.server,
      handler.tool,
      interpolate(handler.input ?? {}, input, hookVarsOf(input, ctx.cwd)),
    )
    const text = capOutput(
      result.content
        .filter((block) => block.type === 'text' && 'text' in block)
        .map((block) => String(block.text ?? ''))
        .join('\n'),
    )
    const parsed =
      result.isError === true
        ? { error: 'hooks.mcp.toolError' }
        : parseStdout(text.text, input.hook_event_name)
    // An MCP tool failing is a failure, not a policy decision: only its output may block a call
    const status = statusFor(
      {
        exitCode: result.isError === true ? 1 : 0,
        ...('error' in parsed && parsed.error ? { parseError: parsed.error } : {}),
      },
      handler.onFailure,
    )

    return resultOf(id, source, handler, status, startedAt, {
      stdout: text.text,
      ...('error' in parsed && parsed.error ? { error: parsed.error } : {}),
      ...('output' in parsed && parsed.output ? { output: parsed.output } : {}),
    })
  } catch (error) {
    // A timeout is a failure like any other: `onFailure: block` has to see it, not just `continue`
    const timedOut = signal.aborted && !ctx.signal.aborted

    return resultOf(
      id,
      source,
      handler,
      statusFor({ timedOut, aborted: ctx.signal.aborted, failure: true }, handler.onFailure),
      startedAt,
      {
        error: error instanceof Error ? error.message : String(error),
      },
    )
  }
}

const promptTextOf = (input: HookInput, prompt: string) => {
  const json = JSON.stringify(input)

  return prompt.includes('$ARGUMENTS')
    ? prompt.replaceAll('$ARGUMENTS', json)
    : `${prompt}\n\n${json}`
}

const collectModelText = async (
  prompt: string,
  signal: AbortSignal,
  tools: boolean | undefined,
  sessionId: string,
): Promise<string> => {
  const { models, model } = await hookModel()

  if (tools) {
    const cwd = process.cwd()

    return (
      await runExplore({
        prompt,
        roots: [{ label: 'workspace', path: cwd }],
        host: {
          cwd,
          resolvePath: (path) => ({
            path: isAbsolute(path) ? path : resolve(cwd, path),
            note: null,
          }),
          roots: [{ label: 'workspace', path: cwd }],
          notify: () => {},
          ask: async () => {
            throw new AppError('hooks.agent.noUserInput')
          },
          setTodos: () => {},
        },
        models,
        model,
        signal,
        skipHooks: true,
      })
    ).text
  }

  const stream = models.streamSimple(
    model,
    {
      systemPrompt: 'Return only the decision JSON object, with no prose around it.',
      messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
    },
    { signal, sessionId },
  )
  let text = ''

  for await (const event of stream) {
    if (event.type === 'text_delta' && typeof event.delta === 'string') {
      text += event.delta
    }
  }

  await stream.result()

  return text.trim()
}

const runModelHandler = async (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'prompt' | 'agent' }>,
  source: HookResult['source'],
  ctx: RunContext,
): Promise<HookResult> => {
  const id = randomUUID()
  const startedAt = performance.now()
  const timeoutMs = (handler.timeout ?? defaultTimeout(input.hook_event_name, handler.type)) * 1000
  const signal = ctx.background
    ? ctx.signal
    : AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])

  try {
    const text = await collectModelText(
      promptTextOf(input, handler.prompt),
      signal,
      handler.type === 'agent',
      // The handler is a one-off side request, so it names itself as its conversation
      id,
    )
    const parsed = parseStdout(text, input.hook_event_name)

    const status = statusFor(
      {
        exitCode: parsed.output ? 0 : 1,
        ...(parsed.error ? { parseError: parsed.error } : {}),
      },
      handler.onFailure,
    )

    return resultOf(id, source, handler, status, startedAt, {
      stdout: capOutput(text).text,
      ...(parsed.output
        ? { output: parsed.output }
        : { error: parsed.error ?? new AppError('hooks.model.noDecision').message }),
    })
  } catch (error) {
    // A timeout is a failure like any other: `onFailure: block` has to see it, not just `continue`
    const timedOut = signal.aborted && !ctx.signal.aborted

    return resultOf(
      id,
      source,
      handler,
      statusFor({ timedOut, aborted: ctx.signal.aborted, failure: true }, handler.onFailure),
      startedAt,
      {
        error: error instanceof Error ? error.message : String(error),
      },
    )
  }
}

export const runHookHandler = (
  input: HookInput,
  handler: HookResult['handler'],
  source: HookResult['source'],
  ctx: RunContext,
): Promise<HookResult> => {
  if (handler.type === 'command') {
    return runCommand(input, handler, source, ctx)
  }

  if (handler.type === 'http') {
    return runHttp(input, handler, source, ctx)
  }

  if (handler.type === 'mcp_tool') {
    return runMcpTool(input, handler, source, ctx)
  }

  return runModelHandler(input, handler, source, ctx)
}
