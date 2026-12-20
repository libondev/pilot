import type {
  SshConnection,
  SshHostKey,
  SshHostKeyInfo,
} from '../../../../shared/workspace/connections.js'
import type { RpcErrorCode } from '../protocol.js'
import type { HelperTransport } from '../transport.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { messageOf } from '../../../../shared/core/guards.js'
import { credentialStore } from '../../credentials.js'
import { askpassBinaryPath } from '../helper-binary.js'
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
  secret?: string
}

export type SshFailure = {
  code: RpcErrorCode
  message: string
}

export const sshExecutable = (): string => {
  const override = process.env.PILOT_SSH_BINARY?.trim()

  if (override) {
    return override
  }

  if (isWindows) {
    const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')

    if (existsSync(system)) {
      return system
    }

    return 'ssh.exe'
  }

  return 'ssh'
}

const sshTool = (name: string): string => {
  const override = process.env[`PILOT_${name.toUpperCase()}_BINARY`]?.trim()

  if (override) {
    return override
  }

  const ssh = sshExecutable()
  const sibling = join(dirname(ssh), isWindows ? `${name}.exe` : name)

  return existsSync(sibling) ? sibling : isWindows ? `${name}.exe` : name
}

const optionPath = (path: string) => {
  const normalized = isWindows ? path.replaceAll('\\', '/') : path

  return /\s/.test(normalized) ? `"${normalized}"` : normalized
}

/** Builds OpenSSH arguments; secrets never appear here, only in the askpass environment. */
export const buildSshArgs = (
  connection: Pick<SshConnection, 'host' | 'port' | 'user' | 'auth' | 'proxyCommand'>,
): string[] => {
  const auth = connection.auth
  const interactive =
    auth.kind === 'password' || (auth.kind === 'key' && Boolean(auth.credentialId))
  const args = ['-T', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15']

  if (interactive) {
    args.push('-o', 'BatchMode=no', '-o', 'NumberOfPasswordPrompts=1')
  } else {
    args.push('-o', 'BatchMode=yes')
  }

  args.push('-p', String(connection.port), '-l', connection.user)

  if (connection.proxyCommand?.trim()) {
    args.push('-o', `ProxyCommand=${connection.proxyCommand.trim()}`)
  }

  const knownHosts = process.env.PILOT_SSH_KNOWN_HOSTS?.trim()

  if (knownHosts) {
    args.push('-o', `UserKnownHostsFile=${optionPath(knownHosts)}`)
  }

  if (auth.kind === 'agent') {
    args.push('-o', 'PreferredAuthentications=publickey')
  } else if (auth.kind === 'key') {
    args.push(
      '-i',
      auth.keyPath,
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'PreferredAuthentications=publickey',
    )
  } else {
    args.push(
      '-o',
      'PubkeyAuthentication=no',
      '-o',
      'PreferredAuthentications=password,keyboard-interactive',
    )
  }

  return args
}

export const sshSpawnEnv = (secret?: string, askpassPath?: string): NodeJS.ProcessEnv => {
  if (secret === undefined) {
    return { ...process.env }
  }

  return {
    ...process.env,
    SSH_ASKPASS: askpassPath ?? askpassBinaryPath(),
    SSH_ASKPASS_REQUIRE: 'force',
    DISPLAY: process.env.DISPLAY || 'pilot',
    PILOT_SSH_SECRET: secret,
  }
}

const cleanedMessage = (stderr: string, stdout: string, code: number | null) => {
  const lines = `${stderr}\n${stdout}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) => line && !/^[+@#*-]{3,}/.test(line) && !/^Warning: Permanently added/i.test(line),
    )

  const text = lines.slice(0, 4).join(' ').trim()

  return (text || `ssh exited with code ${code ?? 'unknown'}`).slice(0, 600)
}

export const classifySshFailure = (input: {
  code?: number | null
  stderr?: string
  stdout?: string
  error?: unknown
}): SshFailure => {
  const errorCode = (input.error as NodeJS.ErrnoException | undefined)?.code
  const stderr = input.stderr ?? ''
  const stdout = input.stdout ?? ''
  const raw = `${stderr}\n${stdout}\n${input.error ? messageOf(input.error) : ''}`
  const message = input.error
    ? messageOf(input.error)
    : cleanedMessage(stderr, stdout, input.code ?? null)

  if (errorCode === 'ENOENT') {
    return { code: 'not_installed', message: `OpenSSH was not found: ${message}` }
  }

  if (
    /host key verification failed|remote host identification has changed|no matching host key type|host key.*(not known|changed)|主机密钥验证失败|远程主机标识.*更改/i.test(
      raw,
    )
  ) {
    return { code: 'host_key', message }
  }

  if (
    /permission denied|authentication failed|too many authentication failures|no supported authentication methods|incorrect passphrase|enter passphrase|load key .*\(?.*(invalid|no such)|no such identity|权限被拒绝|身份验证失败|无法加载密钥/i.test(
      raw,
    )
  ) {
    return { code: 'auth_failed', message }
  }

  if (
    /could not resolve hostname|name or service not known|connection refused|connection timed out|network is unreachable|no route to host|operation timed out|connection closed|connection reset|kex_exchange_identification|banner exchange|broken pipe|proxycommand|proxy command|timed out|连接被拒绝|连接超时|无法解析主机名|操作超时|连接已关闭|网络不可达|没有到主机的路由|连接重置/i.test(
      raw,
    )
  ) {
    return { code: 'unreachable', message }
  }

  return { code: 'helper_failed', message }
}

const captureTool = (
  executable: string,
  args: readonly string[],
  options: CaptureOptions & { label: string },
): Promise<Captured> => {
  let env: NodeJS.ProcessEnv

  try {
    env = sshSpawnEnv(options.secret)
  } catch (error) {
    return Promise.reject(error)
  }

  return captureChild(executable, args, {
    env,
    timeoutMs: options.timeoutMs,
    input: options.input,
    signal: options.signal,
    abortMessage: `${options.label} aborted`,
    timeoutMessage: (timeoutMs) => `${options.label} timed out after ${timeoutMs}ms`,
    spawnFailure: (error) =>
      new RemoteError(
        (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not_installed' : 'helper_failed',
        `${options.label} failed to start: ${messageOf(error)}`,
      ),
  })
}

const captureSsh = (
  connection: SshConnection,
  remoteCommand: string,
  options: CaptureOptions = {},
): Promise<Captured> => {
  const label = `SSH · ${connection.name || `${connection.user}@${connection.host}`}`

  return captureTool(
    sshExecutable(),
    [...buildSshArgs(connection), connection.host, remoteCommand],
    {
      timeoutMs: 60_000,
      ...options,
      label,
    },
  )
}

const failureFrom = (result: Captured, error?: unknown): RemoteError => {
  const failure = classifySshFailure({
    code: result.code,
    stderr: result.stderr.toString('utf8'),
    stdout: result.stdout.toString('utf8'),
    error,
  })

  return new RemoteError(failure.code, failure.message)
}

const secretOf = async (connection: SshConnection): Promise<string | undefined> => {
  const auth = connection.auth

  if (auth.kind === 'agent' || (auth.kind === 'key' && !auth.credentialId)) {
    return undefined
  }

  const label = auth.kind === 'password' ? 'The saved SSH password' : 'The saved SSH key passphrase'

  try {
    return await credentialStore.get(auth.credentialId as string)
  } catch (error) {
    throw new RemoteError('auth_failed', `${label} could not be read: ${messageOf(error)}`)
  }
}

export type SshHelperOptions = {
  connection: SshConnection
  signal?: AbortSignal
}

export const buildSshPortForwardArgs = (
  connection: Pick<SshConnection, 'host' | 'port' | 'user' | 'auth' | 'proxyCommand'>,
  localPort: number,
  remotePort: number,
): string[] => [
  ...buildSshArgs(connection),
  '-o',
  'ExitOnForwardFailure=yes',
  '-N',
  '-L',
  `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
  connection.host,
]

/** Opens a standalone SSH tunnel forwarding a remote loopback port to this machine. */
export const spawnSshPortForward = async (
  connection: SshConnection,
  localPort: number,
  remotePort: number,
  signal?: AbortSignal,
): Promise<ChildProcess> => {
  if (signal?.aborted) {
    throw new RemoteError('aborted', 'SSH port forwarding aborted')
  }

  const secret = await secretOf(connection)

  if (signal?.aborted) {
    throw new RemoteError('aborted', 'SSH port forwarding aborted')
  }

  return spawn(sshExecutable(), buildSshPortForwardArgs(connection, localPort, remotePort), {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
    env: sshSpawnEnv(secret),
  })
}

/** Uploads the helper when missing and keeps one SSH session carrying helper protocol frames. */
export const launchSshHelper = async (options: SshHelperOptions): Promise<HelperTransport> => {
  const { connection, signal } = options
  const secret = await secretOf(connection)

  await installHelper({
    label: `SSH host ${connection.host}`,
    signal,
    run: (script, request) => captureSsh(connection, remoteShell(script), { ...request, secret }),
    failureOf: (result) => failureFrom(result),
    timeoutOf: (error) => new RemoteError('unreachable', error.message),
    uploadFailureOf: (result) => {
      const failure = classifySshFailure({
        code: result.code,
        stderr: result.stderr.toString('utf8'),
        stdout: result.stdout.toString('utf8'),
      })
      const code: RpcErrorCode = (
        ['unreachable', 'auth_failed', 'host_key'] as RpcErrorCode[]
      ).includes(failure.code)
        ? failure.code
        : 'helper_failed'

      return new RemoteError(code, `Failed to upload the remote helper: ${failure.message}`)
    },
  })

  const label = `SSH · ${connection.name || `${connection.user}@${connection.host}`}`
  const child = spawn(
    sshExecutable(),
    [
      ...buildSshArgs(connection),
      connection.host,
      remoteShell(`exec ${helperDirShell}/pilot-helper`),
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: sshSpawnEnv(secret),
    },
  )

  return childTransport(child, label)
}

const hostKeyOf = (type: string, data: string): SshHostKey => {
  const digest = createHash('sha256')
    .update(Buffer.from(data, 'base64'))
    .digest('base64')
    .replace(/=+$/, '')

  return { type, fingerprint: `SHA256:${digest}`, publicKey: `${type} ${data}` }
}

/** Parses known_hosts-style lines into key type, fingerprint and public key. */
export const parseHostKeyLines = (text: string): SshHostKey[] => {
  const keys = new Map<string, SshHostKey>()

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()

    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }

    const fields = trimmed.split(/\s+/)

    if (fields.length < 3) {
      continue
    }

    const type = fields[1] ?? ''
    const data = fields[2] ?? ''

    if (!type.startsWith('ssh-') || !/^[A-Za-z0-9+/=]+$/.test(data)) {
      continue
    }

    const key = hostKeyOf(type, data)

    if (!keys.has(key.publicKey)) {
      keys.set(key.publicKey, key)
    }
  }

  return [...keys.values()]
}

/** Fetches the server's host keys by letting ssh record them in a throwaway known_hosts file. */
export const fetchSshHostKeys = async (connection: SshConnection): Promise<SshHostKeyInfo> => {
  if (
    !connection.host.trim() ||
    /[\s\0]/.test(connection.host) ||
    connection.host.startsWith('-')
  ) {
    throw new RemoteError('invalid', 'The SSH host name is not valid.')
  }

  const dir = mkdtempSync(join(tmpdir(), 'pilot-hostkey-'))
  const known = join(dir, 'known_hosts')
  const globalKnown = join(dir, 'global_known_hosts')

  writeFileSync(known, '')
  writeFileSync(globalKnown, '')

  try {
    const args = [
      '-T',
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'HashKnownHosts=no',
      '-o',
      `UserKnownHostsFile=${optionPath(known)}`,
      '-o',
      `GlobalKnownHostsFile=${optionPath(globalKnown)}`,
      '-o',
      'ConnectTimeout=15',
      '-o',
      'BatchMode=yes',
      '-o',
      'NumberOfPasswordPrompts=0',
      '-p',
      String(connection.port),
      '-l',
      connection.user,
      ...(connection.proxyCommand?.trim()
        ? ['-o', `ProxyCommand=${connection.proxyCommand.trim()}`]
        : []),
      connection.host,
      remoteShell('true'),
    ]
    const result = await captureTool(sshExecutable(), args, {
      timeoutMs: 25_000,
      label: `SSH host key · ${connection.host}`,
    })
    const keys = parseHostKeyLines(readFileSync(known, 'utf8'))

    if (keys.length) {
      return { host: connection.host, port: connection.port, keys }
    }

    throw failureFrom(result)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const sshKnownHostsSpec = (host: string, port: number) =>
  host.includes(':') || port !== 22 ? `[${host}]:${port}` : host

const knownHostsFile = () =>
  process.env.PILOT_SSH_KNOWN_HOSTS?.trim() || join(homedir(), '.ssh', 'known_hosts')

/** Replaces any existing entry for the host with the server's current keys. */
export const trustSshHostKeys = async (connection: SshConnection): Promise<SshHostKeyInfo> => {
  const info = await fetchSshHostKeys(connection)
  const file = knownHostsFile()
  const spec = sshKnownHostsSpec(connection.host, connection.port)

  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })

  if (existsSync(file)) {
    await captureTool(sshTool('ssh-keygen'), ['-R', spec, '-f', file], {
      timeoutMs: 10_000,
      label: 'ssh-keygen',
    }).catch(() => undefined)
    rmSync(`${file}.old`, { force: true })
  }

  const lines = info.keys.map((key) => `${spec} ${key.publicKey}`).join('\n')
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const separator = existing && !existing.endsWith('\n') ? '\n' : ''

  writeFileSync(file, `${existing}${separator}${lines}\n`, { encoding: 'utf8', mode: 0o600 })

  return info
}
