import type { ChatModelRef } from '../../shared/chat/chat.js'
import type { ProviderHeaders } from '../../shared/providers/model-provider-schema.js'
import type { DecideOptions, DecideResult } from '../../shared/tools/decision.js'
import type { ClassifierContext, Models } from '@earendil-works/pi-ai'
import { parseModelValue } from '../../shared/chat/chat.js'
import { readModelProviders } from '../../shared/providers/model-providers.js'
import { createModelRuntime, providerHeaderOverride } from '../../shared/providers/model-runtime.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { credentialStore } from './credentials.js'
import { providerFetch } from './provider-fetch.js'
import { currentSettings } from './settings-store.js'

const failure = (message: string) => new Error(`Decision failed: ${message}`)

/** Resolves an explicit model, then the configured default, then the first decision model on offer. */
export const decisionModelOf = (models: Models, stored?: string, explicit?: ChatModelRef) => {
  if (explicit) {
    return models.getModelOfType('classifier', explicit.providerId, explicit.modelId)
  }

  const chosen = parseModelValue(stored)
  const picked = chosen
    ? models.getModelOfType('classifier', chosen.providerId, chosen.modelId)
    : undefined

  return picked ?? models.getModelsOfType('classifier')[0]
}

export const runDecision = async (
  models: Models,
  context: ClassifierContext,
  options: {
    stored?: string
    explicit?: ChatModelRef
    temperature?: number
    sessionId?: string
    signal?: AbortSignal
    headers?: ProviderHeaders
  } = {},
): Promise<DecideResult> => {
  const model = decisionModelOf(models, options.stored, options.explicit)

  if (!model) {
    throw failure(
      'no decision model is set up. Mark one with the decision role under Settings → Model providers.',
    )
  }

  const result = await models.classify(model, context, {
    signal: options.signal,
    fetch: providerFetch,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    ...providerHeaderOverride(options.headers),
  })

  if (result.stopReason === 'aborted' || options.signal?.aborted) {
    const error = new Error('Decision was cancelled.')
    error.name = 'AbortError'
    throw error
  }

  if (result.stopReason === 'error') {
    throw failure(
      `${model.provider}/${model.id}: ${result.errorMessage ?? 'no decision was returned.'}`,
    )
  }

  return {
    model: { providerId: model.provider, modelId: model.id },
    answers: result.answers,
    ...(result.usage
      ? {
          request: {
            input: result.usage.input,
            output: result.usage.output,
            cacheRead: result.usage.cacheRead,
            cacheWrite: result.usage.cacheWrite,
            totalTokens: result.usage.totalTokens,
            // Priced at the decision model's own rates, not the chatting model's
            model: { providerId: model.provider, modelId: model.id },
          },
        }
      : {}),
  }
}

/** Reads the configured default decision model and provider headers at call time. */
export const makeDecision = async (
  context: ClassifierContext,
  options: DecideOptions & { models?: Models } = {},
): Promise<DecideResult> => {
  const stored = currentSettings()[settingsKeys.tools.decisionModel]
  const providers = readModelProviders()
  const models =
    options.models ??
    createModelRuntime(providers, async (provider) =>
      provider.credentialId ? await credentialStore.get(provider.credentialId) : undefined,
    )
  const target = decisionModelOf(
    models,
    typeof stored === 'string' && stored ? stored : undefined,
    options.model,
  )
  const headers = target
    ? providers.find((entry) => entry.id === target.provider)?.headers
    : undefined

  return runDecision(models, context, {
    ...(typeof stored === 'string' && stored ? { stored } : {}),
    ...(options.model ? { explicit: options.model } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(headers ? { headers } : {}),
  })
}
