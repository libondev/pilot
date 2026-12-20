import type { HelperArch } from '../helper-binary.js'
import { readFile } from 'node:fs/promises'
import { helperBinaryPath } from '../helper-binary.js'
import { RemoteError, remoteHelperVersion } from '../protocol.js'

export type ShellResult = { code: number | null; stdout: Buffer; stderr: Buffer }

export type HelperInstallOptions = {
  label: string
  signal?: AbortSignal
  run: (
    script: string,
    options: { input?: Buffer; timeoutMs: number; signal?: AbortSignal },
  ) => Promise<ShellResult>
  decode?: (buffer: Buffer) => string
  failureOf: (result: ShellResult) => RemoteError
  uploadFailureOf: (result: ShellResult) => RemoteError
  timeoutOf?: (error: RemoteError) => RemoteError
}

export const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

export const remoteShell = (script: string) => `sh -c ${shellQuote(script)}`

export const helperDirShell = `"\${XDG_CACHE_HOME:-$HOME/.cache}/pilot/helper/${remoteHelperVersion}"`

const probeScript = `printf '%s ' "$(uname -m)"; p=${helperDirShell}/pilot-helper; if [ -x "$p" ]; then printf present; else printf missing; fi`
const uploadScript = `set -e; c=${helperDirShell}; mkdir -p "$c"; t="$c/pilot-helper.$$.tmp"; cat > "$t"; chmod 755 "$t"; mv -f "$t" "$c/pilot-helper"`

const archOf = (raw: string): HelperArch | null => {
  if (raw === 'x86_64' || raw === 'amd64') {
    return 'amd64'
  }

  if (raw === 'aarch64' || raw === 'arm64') {
    return 'arm64'
  }

  return null
}

/** One remote round-trip answers the arch and whether the versioned helper is already installed. */
export const installHelper = async (options: HelperInstallOptions): Promise<string> => {
  const decode = options.decode ?? ((buffer: Buffer) => buffer.toString('utf8'))

  const probe = async () => {
    try {
      return await options.run(probeScript, { timeoutMs: 60_000, signal: options.signal })
    } catch (error) {
      if (options.timeoutOf && error instanceof RemoteError && error.code === 'timeout') {
        throw options.timeoutOf(error)
      }

      throw error
    }
  }

  const probed = await probe()

  if (probed.code !== 0) {
    throw options.failureOf(probed)
  }

  const tokens = decode(probed.stdout).trim().split(/\s+/).filter(Boolean)
  const rawArch = tokens[0] ?? ''
  const arch = archOf(rawArch)

  if (!arch) {
    throw new RemoteError(
      'unsupported_platform',
      `${options.label} has unsupported architecture ${rawArch || 'unknown'}`,
    )
  }

  const binary = helperBinaryPath(arch)

  if (tokens.at(-1) === 'present') {
    return binary
  }

  const uploaded = await options.run(uploadScript, {
    timeoutMs: 60_000,
    input: await readFile(binary),
    signal: options.signal,
  })

  if (uploaded.code !== 0) {
    throw options.uploadFailureOf(uploaded)
  }

  return binary
}
