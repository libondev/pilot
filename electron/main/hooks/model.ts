import type { Models } from '@earendil-works/pi-ai'
import { parseModelValue } from '../../../shared/chat/chat.js'
import { AppError } from '../../../shared/core/app-error.js'
import { readModelProviders } from '../../../shared/providers/model-providers.js'
import { createModelRuntime } from '../../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { credentialStore } from '../credentials.js'
import { currentSettings } from '../settings-store.js'

/** The single model choice for prompt and agent hooks, shared by both handlers. */
export const hookModel = async () => {
  const providers = readModelProviders().filter((entry) => entry.disabled !== true)
  const models = createModelRuntime(providers, async (entry) =>
    entry.credentialId ? credentialStore.get(entry.credentialId) : undefined,
  )
  const ref = parseModelValue(currentSettings()[settingsKeys.hooks.backgroundModel])
  const provider =
    providers.find((entry) => entry.id === ref?.providerId && entry.models.length > 0) ??
    providers.find((entry) => entry.models.length > 0)

  if (!provider) {
    throw new AppError('hooks.model.unavailable')
  }

  const modelId =
    (ref && ref.providerId === provider.id ? ref.modelId : undefined) ?? provider.models[0]?.id

  if (!modelId) {
    throw new AppError('hooks.model.unavailable')
  }

  const model = models.getModel(provider.id, modelId)

  if (!model) {
    throw new AppError('hooks.model.unavailable')
  }

  return { models, model, provider } satisfies {
    models: Models
    model: NonNullable<ReturnType<Models['getModel']>>
    provider: (typeof providers)[number]
  }
}
