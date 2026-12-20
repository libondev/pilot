import type { DrawImageOptions, GeneratedImages } from '../../shared/tools/generate-image.js'
import type { ImagesContext, Models } from '@earendil-works/pi-ai'
import {
  isChatImageMimeType,
  chatImageBytesOf,
  maxChatImageBytes,
  parseModelValue,
} from '../../shared/chat/chat.js'
import { providerFetch } from './provider-fetch.js'

/** A failure here is read by the model, so it says what to do rather than carrying an error code. */
const failure = (message: string) => new Error(`Image generation failed: ${message}`)

/**
 * The model a drawing uses: the picked one when it still exists, else the first image model on offer.
 * A stale pick and no pick resolve the same way, so the settings row shows an empty value for both.
 */
const imageModelOf = (models: Models, stored: string | undefined) => {
  const chosen = parseModelValue(stored)
  const picked = chosen
    ? models.getModelOfType('image', chosen.providerId, chosen.modelId)
    : undefined

  return picked ?? models.getModelsOfType('image')[0]
}

/**
 * Asks the configured image model for a picture, or the first one on offer when none is picked. Only
 * models carrying the `image` role are registered for this, and the provider key and endpoint travel
 * with the model.
 */
export const generateImage = async (
  models: Models,
  prompt: string,
  options: DrawImageOptions & { stored?: string } = {},
): Promise<GeneratedImages> => {
  const model = imageModelOf(models, options.stored)

  if (!model) {
    throw failure(
      'no image model is set up. Mark one as an image model under Settings → Model providers.',
    )
  }

  const input: ImagesContext['input'] = [
    { type: 'text', text: prompt },
    ...(options.images ?? []).map((image) => ({
      type: 'image' as const,
      data: image.data,
      mimeType: image.mimeType,
    })),
  ]

  const result = await models.generateImages(
    model,
    { input },
    {
      signal: options.signal,
      fetch: providerFetch,
      ...(options.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
      ...(options.size ? { size: options.size } : {}),
    },
  )

  if (result.stopReason === 'aborted' || options.signal?.aborted) {
    const error = new Error('Image generation was cancelled.')
    error.name = 'AbortError'
    throw error
  }

  if (result.stopReason === 'error') {
    throw failure(
      `${model.provider}/${model.id}: ${result.errorMessage ?? 'no picture was returned.'}`,
    )
  }

  const pictures = result.output.flatMap((block) => (block.type === 'image' ? [block] : []))
  const images = pictures.flatMap((block) =>
    isChatImageMimeType(block.mimeType) && chatImageBytesOf(block.data) <= maxChatImageBytes
      ? [{ data: block.data, mimeType: block.mimeType }]
      : [],
  )

  if (images.length === 0 && pictures.length > 0) {
    const first = pictures[0]
    const reason = isChatImageMimeType(first?.mimeType ?? '')
      ? `a picture larger than ${Math.round(maxChatImageBytes / 1024 / 1024)} MB`
      : `${first?.mimeType ?? 'an unknown picture type'}`

    throw failure(`${model.provider}/${model.id} returned ${reason}, which cannot be stored.`)
  }

  const text = result.output
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')

  return {
    images,
    text,
    ...(result.usage
      ? {
          request: {
            input: result.usage.input,
            output: result.usage.output,
            cacheRead: result.usage.cacheRead,
            cacheWrite: result.usage.cacheWrite,
            totalTokens: result.usage.totalTokens,
            ...(result.usage.imageOutput !== undefined
              ? { imageOutput: result.usage.imageOutput }
              : {}),
            // Priced at the drawing model's own rates, not the chatting model's
            model: { providerId: model.provider, modelId: model.id },
          },
        }
      : {}),
  }
}
