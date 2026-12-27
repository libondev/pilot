import type { ModelProvider } from '../../../shared/providers/model-provider-schema.js'
import type { Api, ClassifierApi, ClassifierModel, Model, Models } from '@earendil-works/pi-ai'
import { parseModelValue } from '../../../shared/chat/chat.js'
import { AppError } from '../../../shared/core/app-error.js'
import { modelHasRole } from '../../../shared/providers/model-provider-schema.js'
import { readModelProviders } from '../../../shared/providers/model-providers.js'
import { createModelRuntime } from '../../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../../shared/settings/settings-keys.js'
import { credentialStore } from '../credentials.js'
import { currentSettings } from '../settings-store.js'

export type HookPromptTarget =
  | { kind: 'chat'; models: Models; model: Model<Api>; provider: ModelProvider }
  | {
      kind: 'decision'
      models: Models
      model: ClassifierModel<ClassifierApi>
      provider: ModelProvider
    }

const hookRuntime = () => {
  const providers = readModelProviders().filter((entry) => entry.disabled !== true)
  const models = createModelRuntime(providers, async (entry) =>
    entry.credentialId ? credentialStore.get(entry.credentialId) : undefined,
  )

  return { providers, models }
}

/** The single chat model choice for agent hooks and chat-backed prompt hooks. */
export const hookModel = async (override?: string) => {
  const { providers, models } = hookRuntime()
  const ref = parseModelValue(override ?? currentSettings()[settingsKeys.hooks.backgroundModel])
  const chatProviders = providers.filter((entry) =>
    entry.models.some((model) => modelHasRole(model, 'chat')),
  )
  const provider = chatProviders.find((entry) => entry.id === ref?.providerId) ?? chatProviders[0]

  if (!provider) {
    throw new AppError('hooks.model.unavailable')
  }

  const preferredId =
    ref && ref.providerId === provider.id
      ? provider.models.find((entry) => entry.id === ref.modelId && modelHasRole(entry, 'chat'))?.id
      : undefined
  const modelId = preferredId ?? provider.models.find((entry) => modelHasRole(entry, 'chat'))?.id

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

/** Picks a decision model when explicitly targeted or when no chat model exists; otherwise chat. */
export const hookPromptTarget = async (override?: string): Promise<HookPromptTarget> => {
  const { providers, models } = hookRuntime()
  const ref = parseModelValue(override ?? currentSettings()[settingsKeys.hooks.backgroundModel])

  if (ref) {
    const provider = providers.find((entry) => entry.id === ref.providerId)

    if (provider) {
      const chat = models.getModel(provider.id, ref.modelId)

      if (chat) {
        return { kind: 'chat', models, model: chat, provider }
      }

      const classifier = models.getModelOfType('classifier', provider.id, ref.modelId)

      if (classifier) {
        return { kind: 'decision', models, model: classifier, provider }
      }
    }
  }

  for (const provider of providers) {
    const def = provider.models.find((entry) => modelHasRole(entry, 'chat'))

    if (def) {
      const chat = models.getModel(provider.id, def.id)

      if (chat) {
        return { kind: 'chat', models, model: chat, provider }
      }
    }
  }

  for (const provider of providers) {
    const def = provider.models.find((entry) => modelHasRole(entry, 'decision'))

    if (def) {
      const classifier = models.getModelOfType('classifier', provider.id, def.id)

      if (classifier) {
        return { kind: 'decision', models, model: classifier, provider }
      }
    }
  }

  throw new AppError('hooks.model.unavailable')
}
