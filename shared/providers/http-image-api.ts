import type {
  AssistantImages,
  ImageApi,
  ImageModel,
  ImagesContext,
  ImagesOptions,
  ImagesOutputContent,
  ProviderImages,
  Usage,
} from '@earendil-works/pi-ai'
import { calculateCost } from '@earendil-works/pi-ai'
import { isRecord } from '../core/guards.js'

export const countOf = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

export const hasHeader = (headers: Record<string, string>, name: string) => {
  const lower = name.toLowerCase()

  return Object.keys(headers).some((key) => key.toLowerCase() === lower)
}

/**
 * Converts optional `aspectRatio` and resolution tier (`1K`, `2K`, ...) into pixel dimensions
 * snapped to `step` (16 for OpenAI gpt-image, 64 for SD WebUI). Returns `undefined` when neither
 * is usable so the endpoint keeps its own default.
 */
export const frameDimensionsOf = (
  aspectRatio: string | undefined,
  size: string | undefined,
  step: number,
): { width: number; height: number } | undefined => {
  const tierMatch = /^(\d+(?:\.\d+)?)\s*[kK]$/.exec(size?.trim() ?? '')
  const factor = tierMatch ? Math.min(8, Math.max(0.25, Number(tierMatch[1]))) : 1
  const pixels = (1024 * factor) ** 2
  const edge = (span: number) => Math.max(step, Math.round(Math.sqrt(span) / step) * step)

  const ratioMatch = /^(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)$/i.exec(aspectRatio?.trim() ?? '')
  const ratio = ratioMatch ? Number(ratioMatch[1]) / Number(ratioMatch[2]) : 1
  const readable = Boolean(ratioMatch) && Number.isFinite(ratio) && ratio > 0

  if (readable) {
    const clamped = Math.min(3, Math.max(1 / 3, ratio))

    return { width: edge(pixels * clamped), height: edge(pixels / clamped) }
  }

  return size ? { width: edge(pixels), height: edge(pixels) } : undefined
}

export const errorMessageOf = (body: unknown, status: number) => {
  if (isRecord(body)) {
    if (isRecord(body.error) && typeof body.error.message === 'string') {
      return body.error.message
    }

    if (typeof body.message === 'string' && body.message) {
      return body.message
    }

    if (typeof body.detail === 'string' && body.detail) {
      return body.detail
    }

    if (typeof body.errors === 'string' && body.errors) {
      return body.errors
    }

    if (typeof body.error === 'string' && body.error) {
      return body.error
    }
  }

  return `The provider answered HTTP ${status}.`
}

export const buildImageUsage = (
  model: ImageModel<ImageApi>,
  counts: {
    input: number
    output: number
    cacheRead?: number
    totalTokens?: number
    imageOutput?: number
  },
): Usage | undefined => {
  const cacheRead = counts.cacheRead ?? 0
  const totalTokens = counts.totalTokens ?? counts.input + counts.output

  if (counts.input === 0 && counts.output === 0 && totalTokens === 0 && cacheRead === 0) {
    return undefined
  }

  const usage: Usage = {
    input: counts.input,
    output: counts.output,
    cacheRead,
    cacheWrite: 0,
    ...(counts.imageOutput !== undefined && counts.imageOutput > 0
      ? { imageOutput: counts.imageOutput }
      : {}),
    totalTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }

  calculateCost(model, usage)

  return usage
}

export type ImageRequestPayload = Record<string, unknown> | FormData

export type ImageRequestPlan = {
  url: string
  headers: Record<string, string>
  /** Payload builder; `withFrame: false` omits size/aspectRatio on a frame-refused retry. */
  body: (withFrame: boolean) => ImageRequestPayload
  hasFrame: boolean
}

export type ParsedImageResponse =
  | { ok: true; output: ImagesOutputContent[]; usage?: Usage; responseId?: string }
  | { ok: false; errorMessage: string }

export type HttpImageStrategy = {
  plan: (
    model: ImageModel<ImageApi>,
    context: ImagesContext,
    options?: ImagesOptions,
  ) => ImageRequestPlan | { errorMessage: string }
  /** True when a 400/422 response means the endpoint rejected the requested frame or size tier. */
  frameRefused: (errorMessage: string) => boolean
  parse: (
    body: unknown,
    model: ImageModel<ImageApi>,
    deps: { fetch: typeof fetch; signal?: AbortSignal },
  ) => Promise<ParsedImageResponse> | ParsedImageResponse
}

/** Shared HTTP pipeline for image generation protocols: plan, send, optional frame fallback, parse. */
export const createHttpImageApi = (strategy: HttpImageStrategy): ProviderImages => ({
  generateImages: async (model, context, options): Promise<AssistantImages> => {
    const result: AssistantImages = {
      api: model.api,
      provider: model.provider,
      model: model.id,
      output: [],
      stopReason: 'stop',
      timestamp: Date.now(),
    }
    const planned = strategy.plan(model, context, options)

    if ('errorMessage' in planned) {
      return { ...result, stopReason: 'error', errorMessage: planned.errorMessage }
    }

    const call = options?.fetch ?? fetch
    const send = async (withFrame: boolean) => {
      const initial = planned.body(withFrame)
      const payload = (await options?.onPayload?.(initial, model)) ?? initial
      const isForm = payload instanceof FormData
      const headers = { ...planned.headers }

      if (isForm) {
        // fetch must generate the multipart boundary header itself.
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() === 'content-type') {
            delete headers[key]
          }
        }
      }

      return call(planned.url, {
        method: 'POST',
        headers,
        body: isForm ? payload : JSON.stringify(payload),
        ...(options?.signal ? { signal: options.signal } : {}),
      })
    }

    try {
      let response = await send(planned.hasFrame)
      let body: unknown = await response.json().catch(() => undefined)

      if (options?.signal?.aborted) {
        return { ...result, stopReason: 'aborted' }
      }

      if (
        !response.ok &&
        planned.hasFrame &&
        (response.status === 400 || response.status === 422) &&
        strategy.frameRefused(errorMessageOf(body, response.status))
      ) {
        response = await send(false)
        body = await response.json().catch(() => undefined)

        if (options?.signal?.aborted) {
          return { ...result, stopReason: 'aborted' }
        }
      }

      if (!response.ok) {
        return {
          ...result,
          stopReason: 'error',
          errorMessage: errorMessageOf(body, response.status),
        }
      }

      const parsed = await strategy.parse(body, model, {
        fetch: call,
        ...(options?.signal ? { signal: options.signal } : {}),
      })

      if (!parsed.ok) {
        return { ...result, stopReason: 'error', errorMessage: parsed.errorMessage }
      }

      return {
        ...result,
        output: parsed.output,
        ...(parsed.usage ? { usage: parsed.usage } : {}),
        ...(parsed.responseId ? { responseId: parsed.responseId } : {}),
      }
    } catch (error) {
      return {
        ...result,
        stopReason: options?.signal?.aborted ? 'aborted' : 'error',
        errorMessage: error instanceof Error ? error.message : String(error),
      }
    }
  },
})
