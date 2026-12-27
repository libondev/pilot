import type { ImageLimits, ImageProcessor, PreparedImage } from './limits.js'
import { parentPort, Worker } from 'node:worker_threads'

const replyTag = 'pilot:image-worker-reply'

type PrepareRequest = {
  readonly id: number
  readonly bytes: Uint8Array
  readonly mimeType: string
  readonly limits: ImageLimits
}

type PrepareReply =
  | {
      readonly type: typeof replyTag
      readonly kind: 'prepared'
      readonly id: number
      readonly result: PreparedImage | undefined
    }
  | {
      readonly type: typeof replyTag
      readonly kind: 'failed'
      readonly id: number
      readonly error: string
    }

const isPrepareReply = (value: unknown): value is PrepareReply =>
  value !== null &&
  typeof value === 'object' &&
  'type' in value &&
  (value as { type: unknown }).type === replyTag

class WorkerUnavailable extends Error {}

type PendingRequest = {
  resolve: (value: PreparedImage | undefined) => void
  reject: (reason?: unknown) => void
}

class ImageThread {
  readonly #worker: Worker
  readonly #pending = new Map<number, PendingRequest>()
  readonly #idleMs: number
  readonly #onExit: (exited: ImageThread) => void
  #nextId = 0
  #idle: ReturnType<typeof setTimeout> | undefined
  #started = false

  constructor(file: URL, idleMs: number, onExit: (exited: ImageThread) => void) {
    this.#idleMs = idleMs
    this.#onExit = onExit

    try {
      this.#worker = new Worker(file)
    } catch (error) {
      throw new WorkerUnavailable('The image worker cannot start', { cause: error })
    }

    this.#worker.on('message', (reply: unknown) => {
      // Ignore internal Node channel messages (for example `watch:require` in dev).
      if (!isPrepareReply(reply)) {
        return
      }

      this.#started = true
      const request = this.#pending.get(reply.id)

      if (request === undefined) {
        return
      }

      this.#pending.delete(reply.id)

      if (reply.kind === 'failed') {
        request.reject(new Error(reply.error))
      } else {
        request.resolve(reply.result)
      }

      this.#settled()
    })

    const fail = (error: unknown) => {
      const failure = this.#started
        ? error
        : new WorkerUnavailable('The image worker cannot start', { cause: error })

      for (const request of this.#pending.values()) {
        request.reject(failure)
      }

      this.#pending.clear()
      this.#exit()
    }

    this.#worker.on('error', fail)
    this.#worker.on('exit', (code) => fail(new Error(`The image worker exited with code ${code}`)))
    this.#settled()
  }

  prepare(
    bytes: Uint8Array,
    mimeType: string,
    limits: ImageLimits,
  ): Promise<PreparedImage | undefined> {
    const id = this.#nextId++
    // Copy before transferring so the caller's (possibly pooled Buffer) memory stays intact.
    const copy = new Uint8Array(bytes)

    this.#worker.ref()
    this.#worker.postMessage({ id, bytes: copy, mimeType, limits } satisfies PrepareRequest, [
      copy.buffer,
    ])
    let resolve: PendingRequest['resolve'] = () => {}
    let reject: PendingRequest['reject'] = () => {}
    const promise = new Promise<PreparedImage | undefined>((res, rej) => {
      resolve = res
      reject = rej
    })
    this.#pending.set(id, { resolve, reject })

    if (this.#idle !== undefined) {
      clearTimeout(this.#idle)
      this.#idle = undefined
    }

    return promise
  }

  #settled(): void {
    if (this.#pending.size > 0) {
      return
    }

    this.#worker.unref()
    this.#idle = setTimeout(() => this.#exit(), this.#idleMs)
    this.#idle.unref()
  }

  #exit(): void {
    if (this.#idle !== undefined) {
      clearTimeout(this.#idle)
      this.#idle = undefined
    }

    this.#onExit(this)
    void this.#worker.terminate()
  }
}

export const threadedImages = (
  file: URL,
  idleMs: number,
  inProcess: () => Promise<ImageProcessor>,
): ImageProcessor => {
  let thread: ImageThread | undefined
  let fallback: Promise<ImageProcessor> | undefined

  return {
    async prepare(bytes, mimeType, limits) {
      if (fallback !== undefined) {
        return (await fallback).prepare(bytes, mimeType, limits)
      }

      try {
        thread ??= new ImageThread(file, idleMs, (exited) => {
          if (thread === exited) {
            thread = undefined
          }
        })

        return await thread.prepare(bytes, mimeType, limits)
      } catch (error) {
        if (!(error instanceof WorkerUnavailable)) {
          throw error
        }

        fallback ??= inProcess()

        return (await fallback).prepare(bytes, mimeType, limits)
      }
    },
  }
}

export const serveImages = (images: ImageProcessor): void => {
  const port = parentPort

  if (port === null) {
    throw new Error('The image worker needs a parent thread')
  }

  port.on('message', (request: PrepareRequest) => {
    void images.prepare(request.bytes, request.mimeType, request.limits).then(
      (result) =>
        port.postMessage({
          type: replyTag,
          kind: 'prepared',
          id: request.id,
          result,
        } satisfies PrepareReply),
      (error: unknown) =>
        port.postMessage({
          type: replyTag,
          kind: 'failed',
          id: request.id,
          error: error instanceof Error ? error.message : String(error),
        } satisfies PrepareReply),
    )
  })
}
