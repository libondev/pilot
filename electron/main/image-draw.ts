import type { DrawImageOptions, GeneratedImages } from '../../shared/tools/generate-image.js'
import type { Models } from '@earendil-works/pi-ai'
import { readModelProviders } from '../../shared/providers/model-providers.js'
import { createModelRuntime } from '../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { credentialStore } from './credentials.js'
import { generateImage } from './generate-image.js'
import { currentSettings } from './settings-store.js'

/**
 * One drawing, with the model and its key read when the call runs rather than when the host was built:
 * a settings change applies to the next picture. A caller that already holds a runtime passes it in.
 */
export const drawPicture = async (
  prompt: string,
  options: DrawImageOptions & { models?: Models } = {},
): Promise<GeneratedImages> => {
  const stored = currentSettings()[settingsKeys.tools.imageModel]
  const models =
    options.models ??
    createModelRuntime(readModelProviders(), async (provider) =>
      provider.credentialId ? await credentialStore.get(provider.credentialId) : undefined,
    )

  return generateImage(models, prompt, {
    ...(options.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
    ...(options.size ? { size: options.size } : {}),
    ...(typeof stored === 'string' && stored ? { stored } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
}
