import type { HelperTransport } from '../transport.js'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { messageOf } from '../../../../shared/core/guards.js'
import { helperBinaryPath, type HelperArch } from '../helper-binary.js'
import { RemoteError, remoteHelperVersion } from '../protocol.js'
import { childTransport } from '../transport.js'

const wslExe = 'wsl.exe'

type Captured = { code: number | null; stdout: Buffer; stderr: Buffer }

type CaptureOptions = {
  timeoutMs?: number
  input?: Buffer
  signal?: AbortSignal
}

/** WSL's own output (--list, errors) is UTF-16LE while a Linux command's stdout is UTF-8. */
export const decodeWslOutput = (buffer: Buffer): string => {
  if (!buffer.length) {
    return ''
  }

  const hasBom = buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe
  const sample = buffer.subarray(0, Math.min(buffer.length, 64))
  let zeroEven = 0
  let zeroOdd = 0

  for (let index = 0; index < sample.length; index += 1) {
    if (sample[index] === 0) {
      if (index % 2 === 0) {
        zeroEven += 1
      } else {
        zeroOdd += 1
      }
    }
  }

  const utf16 = hasBom || (zeroOdd > zeroEven && zeroOdd > 0)
  const text = utf16 ? buffer.toString('utf16le') : buffer.toString('utf8')

  return text.replace(/^\uFEFF/, '').replaceAll('\u0000', '')
}

const capture = (args: string[], options: CaptureOptions = {}): Promise<Captured> =>
  new Promise<Captured>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new RemoteError('aborted', 'WSL command aborted'))
      return
    }

    const child = spawn(wslExe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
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
        reject(new RemoteError('aborted', 'WSL command aborted'))
      })
    }

    const timer =
      options.timeoutMs !== undefined
        ? setTimeout(() => {
            finish(() => {
              child.kill()
              reject(new RemoteError('timeout', `wsl.exe timed out after ${options.timeoutMs}ms`))
            })
          }, options.timeoutMs)
        : undefined

    timer?.unref?.()
    options.signal?.addEventListener('abort', onAbort, { once: true })

    child.once('error', (error: Error) => {
      finish(() => {
        const code = (error as NodeJS.ErrnoException).code
        reject(
          new RemoteError(
            code === 'ENOENT' ? 'not_installed' : 'helper_failed',
            `wsl.exe failed to start: ${messageOf(error)}`,
          ),
        )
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

const wslFailure = (
  result: Captured,
  fallback: 'distro_unavailable' | 'helper_failed',
): RemoteError => {
  const stderr = decodeWslOutput(result.stderr).trim()
  const output = decodeWslOutput(result.stdout).trim()
  const message = stderr || output || `wsl.exe exited with code ${result.code ?? 'unknown'}`
  const lower = message.toLowerCase()

  if (
    lower.includes('no distribution') ||
    lower.includes('distribution with the supplied name') ||
    message.includes('没有') ||
    message.includes('不存在')
  ) {
    return new RemoteError('distro_missing', message)
  }

  return new RemoteError(fallback, message)
}

export const listWslDistros = async (options: CaptureOptions = {}): Promise<string[]> => {
  const result = await capture(['-l', '-q'], { timeoutMs: 10_000, ...options })

  if (result.code !== 0) {
    throw wslFailure(result, 'distro_unavailable')
  }

  return decodeWslOutput(result.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

const remoteArchOf = async (distro: string, signal?: AbortSignal): Promise<HelperArch> => {
  const result = await capture(['-d', distro, '-e', 'uname', '-m'], { timeoutMs: 30_000, signal })

  if (result.code !== 0) {
    throw wslFailure(result, 'distro_unavailable')
  }

  const raw = decodeWslOutput(result.stdout).trim()

  if (raw === 'x86_64') {
    return 'amd64'
  }

  if (raw === 'aarch64' || raw === 'arm64') {
    return 'arm64'
  }

  throw new RemoteError(
    'unsupported_platform',
    `WSL distro ${distro} has unsupported architecture ${raw || 'unknown'}`,
  )
}

const helperDirShell = `"\${XDG_CACHE_HOME:-$HOME/.cache}/pilot/helper/${remoteHelperVersion}"`

const ensureHelperUploaded = async (
  distro: string,
  binaryPath: string,
  signal?: AbortSignal,
): Promise<void> => {
  const check = `p=${helperDirShell}/pilot-helper; if [ -x "$p" ]; then printf present; else printf missing; fi`
  const checked = await capture(['-d', distro, '-e', 'sh', '-c', check], {
    timeoutMs: 60_000,
    signal,
  })

  if (checked.code !== 0) {
    throw wslFailure(checked, 'distro_unavailable')
  }

  if (decodeWslOutput(checked.stdout).trim() === 'present') {
    return
  }

  const upload = `set -e; c=${helperDirShell}; mkdir -p "$c"; t="$c/pilot-helper.$$.tmp"; cat > "$t"; chmod 755 "$t"; mv -f "$t" "$c/pilot-helper"`
  const uploaded = await capture(['-d', distro, '-e', 'sh', '-c', upload], {
    timeoutMs: 60_000,
    input: await readFile(binaryPath),
    signal,
  })

  if (uploaded.code !== 0) {
    throw wslFailure(uploaded, 'helper_failed')
  }
}

export type WslHelperOptions = {
  distro: string
  signal?: AbortSignal
}

/** Uploads the helper into the distro when missing and launches it over wsl.exe stdio. */
export const launchWslHelper = async (options: WslHelperOptions): Promise<HelperTransport> => {
  const distro = options.distro.trim()

  if (!distro) {
    throw new RemoteError('distro_missing', 'No WSL distro name was given.')
  }

  const arch = await remoteArchOf(distro, options.signal)
  const binary = helperBinaryPath(arch)

  await ensureHelperUploaded(distro, binary, options.signal)

  const launch = `exec ${helperDirShell}/pilot-helper`
  const child = spawn(wslExe, ['-d', distro, '-e', 'sh', '-c', launch], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  return childTransport(child, `WSL · ${distro}`)
}
