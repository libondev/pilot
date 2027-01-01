import type { ChatUsageRequest } from '../../../shared/chat/chat.js'
import type {
  HookEvent,
  HookInput,
  HookOutput,
  HookResult,
  HookStatus,
} from '../../../shared/hooks/types.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import type { ProcessExit, ProcessHandle } from '../workspace/types.js'
import type { ClassifierContext, JsonObject } from '@earendil-works/pi-ai'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute, posix, resolve } from 'node:path'
import process from 'node:process'
import { addSessionUsage } from '../../../shared/chat/chat-store.js'
import { AppError } from '../../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../../shared/core/guards.js'
import { capOutput, parseStdout } from '../../../shared/hooks/protocol.js'
import { dataDir, dataPath } from '../../../shared/storage/json-file.js'

/** The paths a hook config may reference without knowing where Pilot or the workspace lives. */
type HookVars = {
  PILOT_PROJECT_DIR: string
  PILOT_HOOKS_ROOT: string
  PILOT_HOOKS_DATA: string
  PILOT_EFFORT: string
  PILOT_REMOTE: string
}

const placeholder = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

const hookVarsOf = (input: HookInput, cwd: string): HookVars => ({
  PILOT_PROJECT_DIR: cwd,
  PILOT_HOOKS_ROOT: dataDir(),
  PILOT_HOOKS_DATA: dataPath('hook-data'),
  PILOT_EFFORT:
    typeof input.effort === 'object' && input.effort && typeof input.effort.level === 'string'
      ? input.effort.level
      : '',
  PILOT_REMOTE: '',
})

/**
 * An unknown name is left as written: an emptied path is harder to diagnose than a literal in the
 * error.
 */
const expandPlaceholders = (text: string, vars: HookVars): string =>
  text.replace(
    placeholder,
    (match, name: string) => (vars as Record<string, string>)[name] ?? match,
  )
import { isWindows } from '../../../shared/platform.js'
import {
  modelRetryOptions,
  preferredThinkingRequest,
  providerHeaderOverride,
} from '../../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { isLocalConnectionId, localConnectionId } from '../../../shared/workspace/connections.js'
import { usageRequestOf } from '../chat-usage.js'
import { runDecision } from '../decision.js'
import { callHookTool, whenMcpServerReady } from '../mcp/manager.js'
import { providerFetch } from '../provider-fetch.js'
import { currentSettings } from '../settings-store.js'
import { runExplore } from '../subagent.js'
import { windowsShellConfig } from '../tools/bash-windows.js'
import { toolLimits } from '../tools/index.js'
import { killProcessTree } from '../workspace/process-tree.js'
import { workspaceBackend } from '../workspace/registry.js'
import { shellQuote } from '../workspace/transports/helper-install.js'
import { hookModel, hookPromptTarget } from './model.js'

type RunContext = {
  signal: AbortSignal
  /** The conversation a hook model call is billed to. */
  sessionId: string
  cwd: string
  /** Host directory used when a local user hook needs a cwd but the session workspace is remote. */
  spawnCwd?: string
  env?: Record<string, string>
  background?: boolean
  connectionId?: ConnectionId
}

const children = new Set<ChildProcess>()

const forceKill = (child: ChildProcess) => {
  void killProcessTree(child, 'KILL')
}

const killChild = (child: ChildProcess) => {
  void killProcessTree(child, 'TERM')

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

const safeTimeoutMs = (seconds: number | undefined, event: HookEvent, type: string) => {
  const raw = seconds ?? defaultTimeout(event, type)
  const clamped = Number.isFinite(raw)
    ? Math.min(Math.max(raw, 1), 3600)
    : defaultTimeout(event, type)

  return Math.round(clamped * 1000)
}

const raceSignal = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> => {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error('Aborted'))
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('Aborted'))

    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

const handlerSignal = (ctx: RunContext, timeoutMs: number): AbortSignal =>
  ctx.background ? ctx.signal : AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])

const expandCommand = (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'command' }>,
  ctx: RunContext,
) => {
  const vars = hookVarsOf(input, ctx.cwd)

  return {
    vars,
    expandedCommand: expandPlaceholders(handler.command, vars),
    expandedArgs: (handler.args ?? []).map((arg) => expandPlaceholders(arg, vars)),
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

  // A null code is a process that died without a status; only handlers with no exit code at all
  // (http, mcp, model) leave it undefined and count as success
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

const windowsScriptShell = (command: string) => isWindows && /\.(cmd|bat)$/i.test(command)

/** WSL's legacy launcher needs stdin, which a `shell:` spawn does not provide. */
const bashShell = () => {
  if (!isWindows) {
    return 'bash'
  }

  const config = windowsShellConfig()

  return config !== null && config.commandTransport !== 'stdin' ? config.shell : null
}

const resolveShell = (declared: 'bash' | 'powershell' | 'cmd' | undefined) => {
  if (declared === 'powershell') {
    return isWindows ? 'powershell.exe' : 'pwsh'
  }

  if (declared === 'bash') {
    return bashShell() ?? 'bash'
  }

  if (declared === 'cmd') {
    return isWindows ? 'cmd.exe' : undefined
  }

  if (!isWindows) {
    return undefined
  }

  // The reference behaviour is a POSIX shell, so a Windows install uses Git Bash when it has one and
  // falls back to PowerShell rather than silently running cmd syntax
  return bashShell() ?? 'powershell.exe'
}

const quoteWindowsArg = (arg: string) =>
  /^[\w./:=@\\-]+$/.test(arg) ? arg : `"${arg.replaceAll('"', '""')}"`

const finishCommand = (params: {
  id: string
  source: HookResult['source']
  handler: Extract<HookResult['handler'], { type: 'command' }>
  input: HookInput
  startedAt: number
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  aborted: boolean
  spawnError?: string
}): HookResult => {
  const { id, source, handler, input, startedAt, stdout, stderr, exitCode, timedOut, aborted } =
    params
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
      ...(params.spawnError !== undefined ? { failure: true } : {}),
    },
    handler.onFailure,
  )
  const cappedOut = capOutput(stdout)
  const cappedErr = capOutput(stderr)
  const timeoutMs = safeTimeoutMs(handler.timeout, input.hook_event_name, 'command')

  return resultOf(id, source, handler, status, startedAt, {
    ...(exitCode !== null ? { exitCode } : {}),
    stdout: cappedOut.text,
    stderr: cappedErr.text,
    ...(params.spawnError ? { error: params.spawnError } : {}),
    ...(timedOut ? { error: `timed out after ${timeoutMs}ms` } : {}),
    ...(parsed.error ? { error: parsed.error } : {}),
    ...(output ? { output } : {}),
  })
}

const runRemoteCommand = async (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'command' }>,
  source: HookResult['source'],
  ctx: RunContext & { connectionId: ConnectionId },
): Promise<HookResult> => {
  const id = randomUUID()
  const startedAt = performance.now()

  if (handler.shell && handler.shell !== 'bash') {
    return resultOf(
      id,
      source,
      handler,
      statusFor({ failure: true }, handler.onFailure),
      startedAt,
      {
        error: `Hook shell '${handler.shell}' is not supported in remote workspaces.`,
      },
    )
  }

  const { vars, expandedCommand, expandedArgs } = expandCommand(input, handler, ctx)
  const command =
    handler.args !== undefined
      ? [expandedCommand, ...expandedArgs].map(shellQuote).join(' ')
      : expandedCommand
  const env: Record<string, string> = { ...ctx.env, ...vars }
  let handle: ProcessHandle

  try {
    handle = await workspaceBackend(ctx.connectionId).exec.spawn(ctx.connectionId, {
      cwd: ctx.cwd,
      mode: 'bash-login',
      command,
      env,
    })
  } catch (error) {
    return resultOf(
      id,
      source,
      handler,
      statusFor({ failure: true }, handler.onFailure),
      startedAt,
      { error: messageOf(error) },
    )
  }

  let stdout = ''
  let stderr = ''
  let timedOut = false
  let aborted = false
  let spawnError: string | undefined
  const timeoutMs = safeTimeoutMs(handler.timeout, input.hook_event_name, 'command')
  const timer = ctx.background
    ? undefined
    : setTimeout(() => {
        timedOut = true
        void handle.kill('TERM').catch(() => undefined)
      }, timeoutMs)
  const onAbort = () => {
    aborted = true
    void handle.kill('TERM').catch(() => undefined)
  }
  const unsubscribe = handle.onOutput((stream, chunk) => {
    if (stream === 'stdout') {
      stdout = appendLimited(stdout, chunk)
    } else {
      stderr = appendLimited(stderr, chunk)
    }
  })

  if (ctx.signal.aborted) {
    onAbort()
  } else {
    ctx.signal.addEventListener('abort', onAbort, { once: true })
  }

  let exit: ProcessExit | undefined

  try {
    exit = await handle.wait()
  } catch (error) {
    if (!aborted && !timedOut) {
      spawnError = messageOf(error)
    }
  }

  unsubscribe()
  ctx.signal.removeEventListener('abort', onAbort)

  if (timer) {
    clearTimeout(timer)
  }

  return finishCommand({
    id,
    source,
    handler,
    input,
    startedAt,
    stdout,
    stderr,
    exitCode: exit?.exitCode ?? null,
    timedOut,
    aborted,
    ...(spawnError ? { spawnError } : {}),
  })
}

const runCommand = async (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'command' }>,
  source: HookResult['source'],
  ctx: RunContext,
): Promise<HookResult> => {
  const id = randomUUID()
  const startedAt = performance.now()
  const hasArgs = handler.args !== undefined
  const shell = resolveShell(handler.shell)
  const scriptShell = windowsScriptShell(handler.command)
  const { vars, expandedCommand, expandedArgs } = expandCommand(input, handler, ctx)
  // Expand placeholders before Windows quoting so substituted values cannot break out of cmd.exe quotes.
  const command =
    scriptShell && hasArgs
      ? `${expandedCommand} ${expandedArgs.map(quoteWindowsArg).join(' ')}`
      : expandedCommand
  const args = scriptShell ? [] : expandedArgs
  // A .cmd/.bat file is only runnable by cmd.exe, whatever shell the handler prefers
  let useShell = shell ?? true

  if (scriptShell) {
    useShell = true
  } else if (hasArgs) {
    useShell = false
  }

  const envFile = input.PILOT_HOOK_ENV_FILE
  const options: SpawnOptions = {
    cwd: ctx.spawnCwd ?? ctx.cwd,
    // The hook's own env file sits between the inherited base and the paths Pilot guarantees
    env: {
      ...baseEnv(ctx.env),
      ...vars,
      ...(typeof envFile === 'string' ? { PILOT_HOOK_ENV_FILE: envFile } : {}),
    },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: !isWindows,
    shell: useShell,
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
  const timeoutMs = safeTimeoutMs(handler.timeout, input.hook_event_name, 'command')
  let resolveAbortGrace: ((code: number | null) => void) | undefined
  let abortGraceTimer: ReturnType<typeof setTimeout> | undefined
  const abortGracePromise = new Promise<number | null>((resolve) => {
    resolveAbortGrace = resolve
  })
  const timer = ctx.background
    ? undefined
    : setTimeout(() => {
        timedOut = true
        killChild(child)
      }, timeoutMs)
  const onAbort = () => {
    aborted = true
    killChild(child)
    abortGraceTimer = setTimeout(() => {
      forceKill(child)
      resolveAbortGrace?.(null)
    }, 1500)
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
  // A kill that never lands must not hold a tool call open: after a fixed grace the timeout is
  // reported regardless of whether `close` arrives
  const exitCode = ctx.background
    ? await Promise.race([closePromise, abortGracePromise])
    : await Promise.race([
        closePromise,
        abortGracePromise,
        new Promise<number | null>((resolve) => {
          graceTimer = setTimeout(() => {
            timedOut = true
            forceKill(child)
            resolve(null)
          }, timeoutMs + 3000)
        }),
      ])

  if (abortGraceTimer) {
    clearTimeout(abortGraceTimer)
  }

  if (graceTimer) {
    clearTimeout(graceTimer)
  }

  if (timer) {
    clearTimeout(timer)
  }
  ctx.signal.removeEventListener('abort', onAbort)
  children.delete(child)

  return finishCommand({
    id,
    source,
    handler,
    input,
    startedAt,
    stdout,
    stderr,
    exitCode,
    timedOut,
    aborted,
    ...(spawnError !== undefined ? { spawnError } : {}),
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
  const timeoutMs = safeTimeoutMs(handler.timeout, input.hook_event_name, 'http')
  const signal = handlerSignal(ctx, timeoutMs)

  try {
    const settings = currentSettings()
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
    const globalAllowed = Array.isArray(globals)
      ? globals.filter((name): name is string => typeof name === 'string')
      : []
    const handlerAllowed = handler.allowedEnvVars ?? []
    // A handler may narrow the global allowlist, never widen it; non-user hooks obey globals only.
    const allowedEnv = new Set<string>(
      globalAllowed.length
        ? handlerAllowed.length
          ? handlerAllowed.filter((name) => globalAllowed.includes(name))
          : globalAllowed
        : source === 'user'
          ? handlerAllowed
          : [],
    )
    const headers = Object.fromEntries(
      Object.entries(handler.headers ?? {}).map(([name, value]) => [
        name,
        value.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_match, variable: string) => {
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
      redirect: allowedUrls.length ? 'manual' : 'follow',
      signal,
    })

    if (allowedUrls.length && response.status >= 300 && response.status < 400) {
      return resultOf(id, source, handler, 'blocked', startedAt, {
        exitCode: response.status,
        error: new AppError('hooks.http.urlNotAllowed').message,
      })
    }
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
    const timedOut = signal.aborted && !ctx.signal.aborted

    return resultOf(
      id,
      source,
      handler,
      statusFor({ timedOut, aborted: ctx.signal.aborted, failure: true }, handler.onFailure),
      startedAt,
      {
        error: messageOf(error),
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
  const timeoutMs = safeTimeoutMs(handler.timeout, input.hook_event_name, 'mcp_tool')
  const signal = handlerSignal(ctx, timeoutMs)

  try {
    await whenMcpServerReady(handler.server, 15_000, signal)
    const result = await raceSignal(
      callHookTool(
        handler.server,
        handler.tool,
        interpolate(handler.input ?? {}, input, hookVarsOf(input, ctx.cwd)),
      ),
      signal,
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
    const timedOut = signal.aborted && !ctx.signal.aborted

    return resultOf(
      id,
      source,
      handler,
      statusFor({ timedOut, aborted: ctx.signal.aborted, failure: true }, handler.onFailure),
      startedAt,
      {
        error: messageOf(error),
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
  cwd: string,
  connectionId: ConnectionId = localConnectionId,
  modelOverride?: string,
): Promise<{ text: string; requests: ChatUsageRequest[] }> => {
  const { models, model, provider } = await hookModel(modelOverride)

  if (tools) {
    const roots = [{ label: 'workspace', path: cwd, connectionId }]
    const result = await runExplore({
      prompt,
      roots,
      host: {
        cwd,
        resolvePath: (path) => {
          const resolved = isLocalConnectionId(connectionId)
            ? isAbsolute(path)
              ? path
              : resolve(cwd, path)
            : posix.resolve(cwd, path)

          return {
            path: resolved,
            location: { connectionId, path: resolved },
            note: null,
          }
        },
        roots,
        notify: () => {},
        ask: async () => {
          throw new AppError('hooks.model.noUserInput')
        },
        setTodos: () => {},
      },
      models,
      model,
      limits: toolLimits(),
      signal,
      skipHooks: true,
    })

    return { text: result.text, requests: result.requests }
  }

  const { model: requestModel, reasoning } = preferredThinkingRequest(model)
  const stream = models.streamSimple(
    requestModel,
    {
      systemPrompt: 'Return only the decision JSON object, with no prose around it.',
      messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
    },
    {
      signal,
      sessionId,
      fetch: providerFetch,
      ...modelRetryOptions,
      ...(reasoning ? { reasoning } : {}),
      ...providerHeaderOverride(provider.headers),
    },
  )
  let text = ''

  for await (const event of stream) {
    if (event.type === 'text_delta' && typeof event.delta === 'string') {
      text += event.delta
    }
  }

  const final = await stream.result()
  const request = usageRequestOf(requestModel, final.usage)

  return { text: text.trim(), requests: request ? [request] : [] }
}

const permissionHookEvents: ReadonlySet<HookEvent> = new Set(['PreToolUse', 'PermissionRequest'])

const evaluateDecisionHook = async (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'prompt' | 'agent' }>,
  target: Extract<Awaited<ReturnType<typeof hookPromptTarget>>, { kind: 'decision' }>,
  sessionId: string,
  signal: AbortSignal,
): Promise<{ output: HookOutput; request?: ChatUsageRequest }> => {
  const isPermission = permissionHookEvents.has(input.hook_event_name)
  const context: ClassifierContext = {
    state: JSON.parse(JSON.stringify(input)) as JsonObject,
    questions: isPermission
      ? {
          decision: {
            type: 'choice',
            instructions: handler.prompt,
            criteria: {
              allow: 'Allow the action to proceed.',
              deny: 'Block and reject the action.',
              ask: 'Ask the user for confirmation.',
            },
          },
        }
      : {
          allow: {
            type: 'bool',
            instructions: handler.prompt,
            criteria: {
              true: 'Allow / continue.',
              false: 'Block / stop.',
            },
          },
        },
  }
  const result = await runDecision(target.models, context, {
    explicit: { providerId: target.provider.id, modelId: target.model.id },
    sessionId,
    signal,
    headers: target.provider.headers,
  })

  if (isPermission) {
    const answer = result.answers.decision

    if (!answer || answer.type !== 'choice') {
      throw new AppError('hooks.model.noDecision')
    }

    const permissionDecision =
      answer.choice === 'allow' || answer.choice === 'deny' || answer.choice === 'ask'
        ? answer.choice
        : 'ask'
    const reason = `Decision model (${target.model.id}) chose ${permissionDecision} (${(answer.confidence * 100).toFixed(1)}% confidence).`

    return {
      output: {
        hookSpecificOutput: {
          hookEventName: input.hook_event_name,
          permissionDecision,
          permissionDecisionReason: reason,
        },
      },
      ...(result.request ? { request: result.request } : {}),
    }
  }

  const answer = result.answers.allow

  if (!answer || answer.type !== 'bool') {
    throw new AppError('hooks.model.noDecision')
  }

  const allowed = answer.probability >= 0.5
  const output: HookOutput = allowed
    ? { continue: true }
    : {
        decision: 'block',
        reason: `Decision model (${target.model.id}) blocked (p(allow)=${(answer.probability * 100).toFixed(1)}%).`,
      }

  return {
    output,
    ...(result.request ? { request: result.request } : {}),
  }
}

const runModelHandler = async (
  input: HookInput,
  handler: Extract<HookResult['handler'], { type: 'prompt' | 'agent' }>,
  source: HookResult['source'],
  ctx: RunContext,
): Promise<HookResult> => {
  const id = randomUUID()
  const startedAt = performance.now()
  const timeoutMs = safeTimeoutMs(handler.timeout, input.hook_event_name, handler.type)
  const signal = handlerSignal(ctx, timeoutMs)

  try {
    if (handler.type === 'prompt') {
      const target = await hookPromptTarget(handler.model)

      if (target.kind === 'decision') {
        const { output, request } = await evaluateDecisionHook(input, handler, target, id, signal)

        if (ctx.sessionId && request) {
          addSessionUsage(ctx.sessionId, request)
        }

        return resultOf(id, source, handler, 'ok', startedAt, {
          stdout: capOutput(JSON.stringify(output)).text,
          output,
        })
      }
    }

    const hookConnectionId = ctx.connectionId ?? localConnectionId
    const hookCwd = isLocalConnectionId(hookConnectionId) ? (ctx.spawnCwd ?? ctx.cwd) : ctx.cwd
    const { text, requests } = await collectModelText(
      promptTextOf(input, handler.prompt),
      signal,
      handler.type === 'agent',
      id,
      hookCwd,
      hookConnectionId,
      handler.model,
    )

    // Billed before the decision is parsed: a malformed answer was paid for too
    if (ctx.sessionId) {
      for (const request of requests) {
        addSessionUsage(ctx.sessionId, request)
      }
    }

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
    const timedOut = signal.aborted && !ctx.signal.aborted

    return resultOf(
      id,
      source,
      handler,
      statusFor({ timedOut, aborted: ctx.signal.aborted, failure: true }, handler.onFailure),
      startedAt,
      {
        error: messageOf(error),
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
    const connectionId = ctx.connectionId ?? localConnectionId

    return isLocalConnectionId(connectionId)
      ? runCommand(input, handler, source, ctx)
      : runRemoteCommand(input, handler, source, { ...ctx, connectionId })
  }

  if (handler.type === 'http') {
    return runHttp(input, handler, source, ctx)
  }

  if (handler.type === 'mcp_tool') {
    return runMcpTool(input, handler, source, ctx)
  }

  return runModelHandler(input, handler, source, ctx)
}
