import type {
  CodespaceConnection,
  CodespaceListing,
  CodespaceSummary,
} from '../../../../shared/workspace/connections.js'
import type { HelperArch } from '../helper-binary.js'
import type { RpcErrorCode } from '../protocol.js'
import type { HelperTransport } from '../transport.js'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { isRecord, messageOf } from '../../../../shared/core/guards.js'
import { helperBinaryPath } from '../helper-binary.js'
import { RemoteError, remoteHelperVersion } from '../protocol.js'
import { childTransport } from '../transport.js'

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

export const buildCodespaceStartArgs = (codespace: string): string[] => [
  'api',
  '--method',
  'POST',
  `/user/codespaces/${encodeURIComponent(codespace)}/start`,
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
  new Promise<Captured>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new RemoteError('aborted', 'GitHub CLI command aborted'))
      return
    }

    const child = spawn(ghExecutable(), args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env,
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let settled = false

    const finish = (fn: () => void) => {
      if (settled) {
        return
      }

      settled = true

      if (timer) {
        clearTimeout(timer)
      }

      options.signal?.removeEventListener('abort', onAbort)
      fn()
    }

    const onAbort = () => {
      finish(() => {
        child.kill()
        reject(new RemoteError('aborted', 'GitHub CLI command aborted'))
      })
    }

    const timer =
      options.timeoutMs !== undefined
        ? setTimeout(() => {
            finish(() => {
              child.kill()
              reject(
                new RemoteError(
                  'timeout',
                  `gh timed out after ${options.timeoutMs}ms${options.label ? ` (${options.label})` : ''}`,
                ),
              )
            })
          }, options.timeoutMs)
        : undefined

    timer?.unref?.()
    options.signal?.addEventListener('abort', onAbort, { once: true })

    child.once('error', (error: Error) => {
      finish(() => {
        const failure = classifyCodespaceFailure({ error })

        reject(new RemoteError(failure.code, failure.message))
      })
    })

    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.stdin?.on('error', () => undefined)

    if (options.input) {
      child.stdin?.end(options.input)
    } else {
      child.stdin?.end()
    }

    child.once('close', (code) => {
      finish(() => resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) }))
    })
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

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

const remoteShell = (script: string) => `sh -c ${shellQuote(script)}`

const helperDirShell = `"\${XDG_CACHE_HOME:-$HOME/.cache}/pilot/helper/${remoteHelperVersion}"`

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

const remoteArchOf = async (
  connection: CodespaceConnection,
  signal?: AbortSignal,
): Promise<HelperArch> => {
  let result: Captured

  try {
    result = await captureCodespace(connection, remoteShell('uname -m'), {
      timeoutMs: 30_000,
      signal,
    })
  } catch (error) {
    if (error instanceof RemoteError && error.code === 'timeout') {
      throw new RemoteError('unreachable', error.message)
    }

    throw error
  }

  if (result.code !== 0) {
    throw failureFrom(result)
  }

  const raw = result.stdout.toString('utf8').trim()

  if (raw === 'x86_64' || raw === 'amd64') {
    return 'amd64'
  }

  if (raw === 'aarch64' || raw === 'arm64') {
    return 'arm64'
  }

  throw new RemoteError(
    'unsupported_platform',
    `Codespace ${connection.codespace} has unsupported architecture ${raw || 'unknown'}`,
  )
}

const ensureHelperUploaded = async (
  connection: CodespaceConnection,
  binaryPath: string,
  signal?: AbortSignal,
): Promise<void> => {
  const check = `p=${helperDirShell}/pilot-helper; if [ -x "$p" ]; then printf present; else printf missing; fi`
  const checked = await captureCodespace(connection, remoteShell(check), {
    timeoutMs: 60_000,
    signal,
  })

  if (checked.code !== 0) {
    throw failureFrom(checked)
  }

  if (checked.stdout.toString('utf8').trim() === 'present') {
    return
  }

  const upload = `set -e; c=${helperDirShell}; mkdir -p "$c"; t="$c/pilot-helper.$$.tmp"; cat > "$t"; chmod 755 "$t"; mv -f "$t" "$c/pilot-helper"`
  const uploaded = await captureCodespace(connection, remoteShell(upload), {
    timeoutMs: 60_000,
    input: await readFile(binaryPath),
    signal,
  })

  if (uploaded.code !== 0) {
    const failure = classifyCodespaceFailure({
      code: uploaded.code,
      stderr: uploaded.stderr.toString('utf8'),
      stdout: uploaded.stdout.toString('utf8'),
    })

    throw new RemoteError(
      ['unreachable', 'auth_failed', 'codespace_missing', 'codespace_stopped'].includes(
        failure.code,
      )
        ? failure.code
        : 'helper_failed',
      `Failed to upload the remote helper: ${failure.message}`,
    )
  }
}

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

  const arch = await remoteArchOf(connection, signal)
  const binary = helperBinaryPath(arch)

  await ensureHelperUploaded(connection, binary, signal)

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
