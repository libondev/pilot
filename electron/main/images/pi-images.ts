import type { ImageLimits, ImageProcessor, PreparedImage } from './limits.js'
import type { ImageJob } from '@earendil-works/pi-images'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { exifOrientation, imageDimensions } from './detect.js'
import { encodeToFit, mayReturnAsIs, withinLimits } from './encode.js'

const loadPiImages = () => import('@earendil-works/pi-images')

type InstanceLifetime = { readonly kind: 'idle'; readonly ms: number } | { readonly kind: 'thread' }

export const DEFAULT_IDLE_MS = 1000

/** Maps packaged `app.asar` paths to `app.asar.unpacked` for worker scripts and WASM assets. */
export const unpackedAsarPath = (filePath: string): string =>
  filePath.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')

const prepareWithJob = (
  job: ImageJob,
  bytes: Uint8Array,
  mimeType: string,
  limits: ImageLimits,
): PreparedImage | undefined => {
  const orientation = exifOrientation(bytes)

  if (mayReturnAsIs(bytes, mimeType, orientation, limits)) {
    const declared = imageDimensions(bytes, mimeType)

    if (declared === undefined || withinLimits(declared, limits)) {
      const stored = job.check(bytes)

      if (stored === undefined) {
        return undefined
      }

      if (withinLimits(stored, limits)) {
        return { data: Buffer.from(bytes).toString('base64'), mimeType }
      }
    }
  }

  const fitted = job.fit(bytes, limits.maxWidth, limits.maxHeight, orientation)

  if (fitted === undefined) {
    return undefined
  }

  return encodeToFit(
    job,
    fitted.from,
    { width: fitted.width, height: fitted.height },
    mimeType,
    limits.maxBytes,
  )
}

export class PiImages implements ImageProcessor {
  readonly #module: WebAssembly.Module | Promise<WebAssembly.Module>
  readonly #lifetime: InstanceLifetime
  #job: Promise<ImageJob> | undefined
  #active = 0
  #drop: ReturnType<typeof setTimeout> | undefined

  constructor(
    module: WebAssembly.Module | Promise<WebAssembly.Module>,
    lifetime: InstanceLifetime,
  ) {
    this.#module = module
    this.#lifetime = lifetime
  }

  async prepare(
    bytes: Uint8Array,
    mimeType: string,
    limits: ImageLimits,
  ): Promise<PreparedImage | undefined> {
    this.#active += 1
    clearTimeout(this.#drop)

    try {
      let job: ImageJob

      for (;;) {
        this.#job ??= Promise.resolve(this.#module).then(async (compiled) => {
          const { openImageJob } = await loadPiImages()

          return openImageJob(compiled)
        })
        const opening = this.#job
        job = await this.#opened(opening)

        if (this.#job === opening) {
          break
        }
      }

      try {
        return prepareWithJob(job, bytes, mimeType, limits)
      } catch (error) {
        // A WASM trap (OOM, decompression bomb ceiling, panic) poisons the instance: drop it.
        this.#job = undefined
        job.close()

        if (error instanceof WebAssembly.RuntimeError) {
          return undefined
        }

        throw error
      }
    } finally {
      this.#active -= 1

      if (this.#active === 0) {
        this.#scheduleDrop()
      }
    }
  }

  async #opened(opening: Promise<ImageJob>): Promise<ImageJob> {
    try {
      return await opening
    } catch (error) {
      if (this.#job === opening) {
        this.#job = undefined
      }

      throw error
    }
  }

  #scheduleDrop(): void {
    const job = this.#job

    if (job === undefined || this.#lifetime.kind === 'thread') {
      return
    }

    this.#drop = setTimeout(() => {
      this.#job = undefined
      void job.then((dropped) => {
        dropped.close()
      })
    }, this.#lifetime.ms)
    this.#drop.unref()
  }
}

export const installedPiImages = (lifetime: InstanceLifetime): ImageProcessor => {
  let images: ImageProcessor | undefined

  return {
    prepare(bytes, mimeType, limits) {
      if (images === undefined) {
        const wasmPath = unpackedAsarPath(
          createRequire(import.meta.url).resolve('@earendil-works/pi-images/pi-images.wasm'),
        )
        images = new PiImages(
          Promise.all([readFile(wasmPath), loadPiImages()]).then(([wasm, { compileImages }]) =>
            compileImages(wasm),
          ),
          lifetime,
        )
      }

      return images.prepare(bytes, mimeType, limits)
    },
  }
}
