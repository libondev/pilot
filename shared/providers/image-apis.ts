import type { ModelImageApi } from './model-provider-schema.js'
import type { ProviderImages } from '@earendil-works/pi-ai'
import { openrouterChatImagesApi } from '@earendil-works/pi-ai/api/openrouter-chat-images.lazy'
import { openrouterImagesApi } from '@earendil-works/pi-ai/api/openrouter-images.lazy'
import { piImageApi } from '@earendil-works/pi-ai/api/pi-image.lazy'
import { isRecord } from '../core/guards.js'
import { googleImagesApi } from './google-images.js'
import { openRouterChatReasoning } from './image-thinking.js'
import { openaiImagesApi } from './openai-images.js'
import { sdWebuiImagesApi } from './sd-webui-images.js'

/** OpenRouter's chat-image adapter ignores reasoning, so its payload gets the model's effort here. */
const withOpenRouterChatReasoning = (api: ProviderImages): ProviderImages => ({
  generateImages: (model, context, options) => {
    const reasoning = openRouterChatReasoning(model)

    if (!reasoning) {
      return api.generateImages(model, context, options)
    }

    const onPayload = options?.onPayload

    return api.generateImages(model, context, {
      ...options,
      onPayload: async (payload, target) => {
        const next = isRecord(payload) ? { ...payload, reasoning } : payload

        return (await onPayload?.(next, target)) ?? next
      },
    })
  },
})

/** Exhaustive strategy table mapping every `ModelImageApi` to its `ProviderImages` factory. */
const imageApiFactories: Record<ModelImageApi, () => ProviderImages> = {
  'openai-images': openaiImagesApi,
  'google-images': googleImagesApi,
  'openrouter-chat-images': () => withOpenRouterChatReasoning(openrouterChatImagesApi()),
  'openrouter-images': openrouterImagesApi,
  'pi-image': piImageApi,
  'sd-webui': sdWebuiImagesApi,
}

export const createImageApiProviders = (): Record<ModelImageApi, ProviderImages> =>
  Object.fromEntries(
    (Object.entries(imageApiFactories) as [ModelImageApi, () => ProviderImages][]).map(
      ([api, create]) => [api, create()],
    ),
  ) as Record<ModelImageApi, ProviderImages>
