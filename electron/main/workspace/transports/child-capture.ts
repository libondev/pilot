import { spawn } from 'node:child_process'
import { RemoteError } from '../protocol.js'

export type ChildCaptureResult = { code: number | null; stdout: Buffer; stderr: Buffer }

export type ChildCaptureOptions = {
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  input?: Buffer
  signal?: AbortSignal
  abortMessage: string
  timeoutMessage: (timeoutMs: number) => string
  spawnFailure: (error: Error) => RemoteError
}

/** Runs a host binary to completion, collecting stdout/stderr under timeout and abort limits. */
export const captureChild = (
  executable: string,
  args: readonly string[],
  options: ChildCaptureOptions,
): Promise<ChildCaptureResult> =>
  new Promise<ChildCaptureResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new RemoteError('aborted', options.abortMessage))
      return
    }

    const child = spawn(executable, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(options.env ? { env: options.env } : {}),
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let settled = false

    const finish = (work: () => void) => {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      work()
    }

    const stop = (error: RemoteError) =>
      finish(() => {
        child.kill()
        reject(error)
      })

    const onAbort = () => stop(new RemoteError('aborted', options.abortMessage))

    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(
            () => stop(new RemoteError('timeout', options.timeoutMessage(options.timeoutMs!))),
            options.timeoutMs,
          )

    timer?.unref?.()
    options.signal?.addEventListener('abort', onAbort, { once: true })

    child.once('error', (error: Error) => finish(() => reject(options.spawnFailure(error))))
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(options.input)
    child.once('close', (code) =>
      finish(() => resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) })),
    )
  })
