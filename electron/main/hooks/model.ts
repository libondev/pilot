import type { Models } from '@earendil-works/pi-ai'
import { parseModelValue } from '../../../shared/chat/chat.js'
import { AppError } from '../../../shared/core/app-error.js'
import { readModelProviders } from '../../../shared/providers/model-providers.js'
import { createModelRuntime } from '../../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { readSettings } from '../../../shared/settings/settings.js'
import { credentialStore } from '../credentials.js'

/** The single model choice for prompt and agent hooks, shared by both handlers. */
export const hookModel = async () => {
  const providers = readModelProviders().filter((entry) => entry.disabled !== true)

  if (!providers.length) {
    throw new AppError('hooks.model.unavailable')
  }

  const models = createModelRuntime(providers, async (entry) =>
    entry.credentialId ? credentialStore.get(entry.credentialId) : undefined,
  )
  const ref = parseModelValue(readSettings()[settingsKeys.hooks.backgroundModel])
  const provider =
    (ref ? providers.find((entry) => entry.id === ref.providerId) : undefined) ?? providers[0]!
  const modelId =
    (ref && ref.providerId === provider.id ? ref.modelId : undefined) ?? provider.models[0]?.id

  if (!modelId) {
    throw new AppError('hooks.model.unavailable')
  }

  const model = models.getModel(provider.id, modelId)

  if (!model) {
    throw new AppError('hooks.model.unavailable')
  }

  return { models, model } satisfies {
    models: Models
    model: NonNullable<ReturnType<Models['getModel']>>
  }
}
