import type { CaptureRequest, CaptureResult, ProcessHandle } from './types.js'
import { RemoteError } from './protocol.js'

const defaultCaptureMaxBuffer = 16 * 1024 * 1024
const stopWaitMs = 2000

/** Shared `exec.capture`: collects output, enforces timeouts/limits, and stops the process before rejecting. */
export const captureProcess = (
  start: () => Promise<ProcessHandle>,
  request: CaptureRequest,
  label: string,
): Promise<CaptureResult> =>
  new Promise<CaptureResult>((resolve, reject) => {
    let handle: ProcessHandle | undefined
    let pendingError: RemoteError | null = null
    let finished = false
    let timeout: NodeJS.Timeout | undefined
    let unsubscribe: (() => void) | undefined
    const maxBuffer = request.maxBuffer ?? defaultCaptureMaxBuffer
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let outputExceeded = false

    const cleanup = () => {
      if (timeout) {
        clearTimeout(timeout)
        timeout = undefined
      }

      unsubscribe?.()
      unsubscribe = undefined
      request.signal?.removeEventListener('abort', onAbort)
    }

    const stopProcess = async (current: ProcessHandle): Promise<void> => {
      await current.kill('KILL').catch(() => undefined)
      await Promise.race([
        current.wait().then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((done) => {
          const timer = setTimeout(done, stopWaitMs)
          timer.unref?.()
        }),
      ])
    }

    const finishReject = (error: RemoteError) => {
      if (finished) {
        return
      }

      if (!handle) {
        pendingError = error
        cleanup()
        return
      }

      finished = true
      cleanup()
      const current = handle

      void stopProcess(current).finally(() => reject(error))
    }

    const onAbort = () => {
      finishReject(new RemoteError('aborted', `${label} aborted`))
    }

    if (request.signal?.aborted) {
      reject(new RemoteError('aborted', 'command aborted'))
      return
    }

    request.signal?.addEventListener('abort', onAbort, { once: true })

    if (request.timeoutMs !== undefined) {
      timeout = setTimeout(() => {
        finishReject(new RemoteError('timeout', `Command timed out after ${request.timeoutMs}ms`))
      }, request.timeoutMs)
      timeout.unref?.()
    }

    void start()
      .then((started) => {
        handle = started

        if (pendingError) {
          finished = true
          const error = pendingError

          void stopProcess(started).finally(() => reject(error))
          return
        }

        if (finished) {
          void stopProcess(started)
          return
        }

        unsubscribe = started.onOutput((stream, chunk) => {
          if (stream === 'stdout') {
            stdout.push(chunk)
            stdoutBytes += chunk.length
          } else {
            stderr.push(chunk)
            stderrBytes += chunk.length
          }

          if (!outputExceeded && stdoutBytes + stderrBytes > maxBuffer) {
            outputExceeded = true
            finishReject(new RemoteError('io', `Command output exceeded ${maxBuffer} bytes`))
          }
        })

        void started
          .wait()
          .then((exit) => {
            if (finished) {
              return
            }

            finished = true
            cleanup()
            resolve({
              stdout: Buffer.concat(stdout),
              stderr: Buffer.concat(stderr),
              ...exit,
            })
          })
          .catch((error) => {
            finishReject(
              error instanceof RemoteError ? error : new RemoteError('io', String(error)),
            )
          })
      })
      .catch((error) => {
        const failure = error instanceof RemoteError ? error : new RemoteError('io', String(error))

        if (pendingError) {
          finished = true
          cleanup()
          reject(pendingError)
          return
        }

        finishReject(failure)
      })
  })
