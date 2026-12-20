import type { HelperTransport } from '../transport.js'
import { spawn } from 'node:child_process'
import { messageOf } from '../../../../shared/core/guards.js'
import { RemoteError } from '../protocol.js'
import { childTransport } from '../transport.js'
import { captureChild } from './child-capture.js'
import { helperDirShell, installHelper } from './helper-install.js'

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
  captureChild(wslExe, args, {
    ...options,
    abortMessage: 'WSL command aborted',
    timeoutMessage: (timeoutMs) => `wsl.exe timed out after ${timeoutMs}ms`,
    spawnFailure: (error) => {
      const code = (error as NodeJS.ErrnoException).code

      return new RemoteError(
        code === 'ENOENT' ? 'not_installed' : 'helper_failed',
        `wsl.exe failed to start: ${messageOf(error)}`,
      )
    },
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

  const run = (
    script: string,
    request: { input?: Buffer; timeoutMs: number; signal?: AbortSignal },
  ) => capture(['-d', distro, '-e', 'sh', '-c', script], request)

  await installHelper({
    label: `WSL distro ${distro}`,
    signal: options.signal,
    run,
    decode: decodeWslOutput,
    failureOf: (result) => wslFailure(result, 'distro_unavailable'),
    uploadFailureOf: (result) => wslFailure(result, 'helper_failed'),
  })

  const launch = `exec ${helperDirShell}/pilot-helper`
  const child = spawn(wslExe, ['-d', distro, '-e', 'sh', '-c', launch], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  return childTransport(child, `WSL · ${distro}`)
}
