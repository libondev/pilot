import type {
  CodespaceConnection,
  CodespaceListing,
  CodespaceSummary,
} from '../../../../shared/workspace/connections.js'
import type { RpcErrorCode } from '../protocol.js'
import type { HelperTransport } from '../transport.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { isRecord, messageOf } from '../../../../shared/core/guards.js'
import { RemoteError } from '../protocol.js'
import { childTransport } from '../transport.js'
import { captureChild } from './child-capture.js'
import { helperDirShell, installHelper, remoteShell } from './helper-install.js'

const isWindows = process.platform === 'win32'

type Captured = { code: number | null; stdout: Buffer; stderr: Buffer }

type CaptureOptions = {
  timeoutMs?: number
  input?: Buffer
  signal?: AbortSignal
}

export const ghExecutable = (): string => {
  const override = process.env.PILOT_GH_BINARY?.trim()

  if (override) {
    return override
  }

  if (isWindows) {
    const standard = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'GitHub CLI', 'gh.exe')

    return existsSync(standard) ? standard : 'gh.exe'
  }

  return 'gh'
}

export const buildCodespaceSshArgs = (codespace: string, remoteCommand: string): string[] => [
  'codespace',
  'ssh',
  '-c',
  codespace,
  '--',
  remoteCommand,
]

export const buildCodespacePortForwardArgs = (
  codespace: string,
  localPort: number,
  remotePort: number,
): string[] => [
  'codespace',
  'ssh',
  '-c',
  codespace,
  '--',
  '-N',
  '-L',
  `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
]

/** Opens a `gh codespace ssh` tunnel forwarding a codespace loopback port to this machine. */
export const spawnCodespacePortForward = async (
  connection: CodespaceConnection,
  localPort: number,
  remotePort: number,
  signal?: AbortSignal,
): Promise<ChildProcess> => {
  if (signal?.aborted) {
    throw new RemoteError('aborted', 'Codespace port forwarding aborted')
  }

  return spawn(
    ghExecutable(),
    buildCodespacePortForwardArgs(connection.codespace, localPort, remotePort),
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: process.env,
    },
  )
}

export const buildCodespaceStartArgs = (codespace: string): string[] => [
  'api',
  '--method',
  'POST',
  `/user/codespaces/${encodeURIComponent(codespace)}/start`,
]

export const buildCodespaceStopArgs = (codespace: string): string[] => [
  'api',
  '--method',
  'POST',
  `/user/codespaces/${encodeURIComponent(codespace)}/stop`,
]

const cleanedMessage = (stderr: string, stdout: string, code: number | null) => {
  const lines = `${stderr}\n${stdout}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  return (lines.slice(0, 4).join(' ').trim() || `gh exited with code ${code ?? 'unknown'}`).slice(
    0,
    600,
  )
}

export const classifyCodespaceFailure = (input: {
  code?: number | null
  stderr?: string
  stdout?: string
  error?: unknown
}): { code: RpcErrorCode; message: string } => {
  const errorCode = (input.error as NodeJS.ErrnoException | undefined)?.code
  const stderr = input.stderr ?? ''
  const stdout = input.stdout ?? ''
  const raw = `${stderr}\n${stdout}\n${input.error ? messageOf(input.error) : ''}`
  const message = input.error
    ? messageOf(input.error)
    : cleanedMessage(stderr, stdout, input.code ?? null)

  if (errorCode === 'ENOENT') {
    return { code: 'not_installed', message: `GitHub CLI (gh) was not found: ${message}` }
  }

  if (
    /codespace["']?\s+scope|gh auth refresh|gh auth login|not logged in|authentication failed|must have admin rights|http 401|http 403|to request it/i.test(
      raw,
    )
  ) {
    return { code: 'auth_failed', message }
  }

  if (/http 404|no codespaces found|codespace .*not found|not found.*codespace/i.test(raw)) {
    return { code: 'codespace_missing', message }
  }

  if (
    /codespace is (stopped|not running|not available)|is stopped|codespace.*(shuttingdown|stopped)/i.test(
      raw,
    )
  ) {
    return { code: 'codespace_stopped', message }
  }

  if (
    /dial tcp|timeout|timed out|connection refused|no such host|network is unreachable|failed to connect|error connecting|i\/o timeout|tls handshake|connection reset/i.test(
      raw,
    )
  ) {
    return { code: 'unreachable', message }
  }

  return { code: 'helper_failed', message }
}

const failureFrom = (result: Captured): RemoteError => {
  const failure = classifyCodespaceFailure({
    code: result.code,
    stderr: result.stderr.toString('utf8'),
    stdout: result.stdout.toString('utf8'),
  })

  return new RemoteError(failure.code, failure.message)
}

const runGh = (
  args: readonly string[],
  options: CaptureOptions & { label?: string } = {},
): Promise<Captured> =>
  captureChild(ghExecutable(), args, {
    env: process.env,
    timeoutMs: options.timeoutMs,
    input: options.input,
    signal: options.signal,
    abortMessage: 'GitHub CLI command aborted',
    timeoutMessage: (timeoutMs) =>
      `gh timed out after ${timeoutMs}ms${options.label ? ` (${options.label})` : ''}`,
    spawnFailure: (error) => {
      const failure = classifyCodespaceFailure({ error })

      return new RemoteError(failure.code, failure.message)
    },
  })

export const parseCodespaceList = (text: string): CodespaceSummary[] => {
  let parsed: unknown

  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return []
  }

  if (!Array.isArray(parsed)) {
    return []
  }

  const rows = new Map<string, CodespaceSummary>()

  for (const entry of parsed) {
    if (!isRecord(entry) || typeof entry.name !== 'string' || !entry.name.trim()) {
      continue
    }

    const name = entry.name.trim()

    rows.set(name, {
      name,
      displayName:
        typeof entry.displayName === 'string' && entry.displayName.trim()
          ? entry.displayName.trim()
          : name,
      repository: typeof entry.repository === 'string' ? entry.repository.trim() : '',
      state: typeof entry.state === 'string' && entry.state.trim() ? entry.state.trim() : 'Unknown',
    })
  }

  return [...rows.values()]
}

export const codespaceWorkspaceFolder = async (
  codespace: string,
  signal?: AbortSignal,
): Promise<string> => {
  try {
    const result = await runGh(['codespace', 'view', '-c', codespace, '--json', 'recentFolders'], {
      timeoutMs: 15_000,
      signal,
    })

    if (result.code !== 0) {
      return ''
    }

    const parsed: unknown = JSON.parse(result.stdout.toString('utf8'))

    if (isRecord(parsed) && Array.isArray(parsed.recentFolders)) {
      const folder = parsed.recentFolders.find(
        (entry): entry is string => typeof entry === 'string' && entry.trim().startsWith('/'),
      )

      return folder?.trim() ?? ''
    }
  } catch {
    // The dialog falls back to /workspaces/<repo> when the folder cannot be read up front
  }

  return ''
}

export const listCodespaces = async (signal?: AbortSignal): Promise<CodespaceListing> => {
  try {
    const result = await runGh(
      ['codespace', 'list', '--limit', '100', '--json', 'name,displayName,repository,state'],
      { timeoutMs: 30_000, signal },
    )

    if (result.code !== 0) {
      const failure = classifyCodespaceFailure({
        code: result.code,
        stderr: result.stderr.toString('utf8'),
        stdout: result.stdout.toString('utf8'),
      })
      const status: CodespaceListing['status'] =
        failure.code === 'not_installed'
          ? 'not_installed'
          : failure.code === 'auth_failed'
            ? 'auth_failed'
            : 'failed'

      return { status, codespaces: [] }
    }

    return { status: 'ok', codespaces: parseCodespaceList(result.stdout.toString('utf8')) }
  } catch (error) {
    if (error instanceof RemoteError) {
      if (error.code === 'not_installed') {
        return { status: 'not_installed', codespaces: [] }
      }

      if (error.code === 'auth_failed') {
        return { status: 'auth_failed', codespaces: [] }
      }
    }

    return { status: 'failed', codespaces: [] }
  }
}

const stateOf = async (codespace: string, signal?: AbortSignal): Promise<string> => {
  const result = await runGh(['codespace', 'view', '-c', codespace, '--json', 'state'], {
    timeoutMs: 30_000,
    signal,
  })

  if (result.code !== 0) {
    throw failureFrom(result)
  }

  try {
    const parsed: unknown = JSON.parse(result.stdout.toString('utf8'))

    if (isRecord(parsed) && typeof parsed.state === 'string' && parsed.state.trim()) {
      return parsed.state.trim()
    }
  } catch {
    // A malformed view reply is reported as a helper failure below.
  }

  throw new RemoteError('helper_failed', `Could not read the state of codespace ${codespace}.`)
}

export const isCodespaceStoppedState = (state: string) =>
  ['stopped', 'shutdown', 'shuttingdown', 'shutting_down'].includes(state.trim().toLowerCase())

const transientStates = new Set([
  'starting',
  'queued',
  'provisioning',
  'awaiting',
  'rebuilding',
  'creating',
  'pending',
])

const delay = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new RemoteError('aborted', 'Codespace start aborted'))
      return
    }

    const onAbort = () => {
      clearTimeout(timer)
      reject(new RemoteError('aborted', 'Codespace start aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    signal?.addEventListener('abort', onAbort, { once: true })
  })

const waitForCodespaceAvailable = async (
  codespace: string,
  options: {
    signal?: AbortSignal
    timeoutMs?: number
    allowStoppedGraceMs?: number
  } = {},
): Promise<void> => {
  const deadline = Date.now() + (options.timeoutMs ?? 120_000)
  let stoppedSince: number | null = null

  for (;;) {
    const state = await stateOf(codespace, options.signal)
    const normalized = state.toLowerCase()

    if (normalized === 'available') {
      return
    }

    if (transientStates.has(normalized)) {
      stoppedSince = null
    } else if (isCodespaceStoppedState(normalized)) {
      if (options.allowStoppedGraceMs) {
        stoppedSince ??= Date.now()

        if (Date.now() - stoppedSince < options.allowStoppedGraceMs) {
          await delay(2_000, options.signal)
          continue
        }
      }

      throw new RemoteError('codespace_stopped', `Codespace ${codespace} is ${state}.`)
    } else if (normalized === 'deleting' || normalized === 'failed' || normalized === 'unknown') {
      throw new RemoteError('codespace_stopped', `Codespace ${codespace} is ${state}.`)
    }

    if (Date.now() >= deadline) {
      throw new RemoteError(
        'unreachable',
        `Codespace ${codespace} did not become available in time (last state: ${state}).`,
      )
    }

    await delay(2_000, options.signal)
  }
}

const waitForCodespaceStopped = async (
  codespace: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<void> => {
  const deadline = Date.now() + (options.timeoutMs ?? 60_000)

  for (;;) {
    const state = await stateOf(codespace, options.signal)
    const normalized = state.trim().toLowerCase()

    if (normalized === 'shutdown' || normalized === 'stopped') {
      return
    }

    if (Date.now() >= deadline) {
      if (isCodespaceStoppedState(state)) {
        return
      }

      throw new RemoteError(
        'unreachable',
        `Codespace ${codespace} did not stop in time (last state: ${state}).`,
      )
    }

    await delay(2_000, options.signal)
  }
}

export const stopCodespace = async (
  connection: CodespaceConnection,
  signal?: AbortSignal,
): Promise<void> => {
  const result = await runGh(buildCodespaceStopArgs(connection.codespace), {
    timeoutMs: 60_000,
    signal,
  })

  if (result.code !== 0) {
    const failure = classifyCodespaceFailure({
      code: result.code,
      stderr: result.stderr.toString('utf8'),
      stdout: result.stdout.toString('utf8'),
    })

    // Stopping an already stopped codespace is the outcome the caller asked for
    if (failure.code !== 'codespace_stopped') {
      throw new RemoteError(failure.code, failure.message)
    }

    return
  }

  await waitForCodespaceStopped(connection.codespace, { signal })
}

export const startCodespace = async (
  connection: CodespaceConnection,
  signal?: AbortSignal,
): Promise<void> => {
  const result = await runGh(buildCodespaceStartArgs(connection.codespace), {
    timeoutMs: 60_000,
    signal,
  })

  if (result.code !== 0) {
    throw failureFrom(result)
  }

  await waitForCodespaceAvailable(connection.codespace, {
    signal,
    timeoutMs: 180_000,
    allowStoppedGraceMs: 15_000,
  })
}

const captureCodespace = (
  connection: CodespaceConnection,
  remoteCommand: string,
  options: CaptureOptions = {},
): Promise<Captured> =>
  runGh(buildCodespaceSshArgs(connection.codespace, remoteCommand), {
    timeoutMs: 60_000,
    ...options,
    label: `Codespace · ${connection.name || connection.codespace}`,
  })

export type CodespaceHelperOptions = {
  connection: CodespaceConnection
  signal?: AbortSignal
}

/** Starts the helper inside the codespace once its state is Available. */
export const launchCodespaceHelper = async (
  options: CodespaceHelperOptions,
): Promise<HelperTransport> => {
  const { connection, signal } = options

  await waitForCodespaceAvailable(connection.codespace, { signal })

  await installHelper({
    label: `Codespace ${connection.codespace}`,
    signal,
    run: (script, request) => captureCodespace(connection, remoteShell(script), request),
    failureOf: (result) => failureFrom(result),
    timeoutOf: (error) => new RemoteError('unreachable', error.message),
    uploadFailureOf: (result) => {
      const failure = classifyCodespaceFailure({
        code: result.code,
        stderr: result.stderr.toString('utf8'),
        stdout: result.stdout.toString('utf8'),
      })
      const code: RpcErrorCode = (
        ['unreachable', 'auth_failed', 'codespace_missing', 'codespace_stopped'] as RpcErrorCode[]
      ).includes(failure.code)
        ? failure.code
        : 'helper_failed'

      return new RemoteError(code, `Failed to upload the remote helper: ${failure.message}`)
    },
  })

  const label = `Codespace · ${connection.name || connection.codespace}`
  const child = spawn(
    ghExecutable(),
    buildCodespaceSshArgs(connection.codespace, remoteShell(`exec ${helperDirShell}/pilot-helper`)),
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env,
    },
  )

  return childTransport(child, label)
}
