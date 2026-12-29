import type {
  ModelProvider,
  ModelProvidersState,
  ModelProviderTestResult,
} from '../../shared/providers/model-provider-schema.js'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { AppError } from '../../shared/core/app-error.js'
import { messageOf, omitUndefined } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { modelHasRole } from '../../shared/providers/model-provider-schema.js'
import {
  createProviderId,
  deleteModelProvider,
  modelProvidersFile,
  parseProviderDraft,
  readModelProviders,
  saveModelProvider,
  setModelProviderDisabled,
} from '../../shared/providers/model-providers.js'
import {
  atEndpointPreset,
  createModelRuntime,
  providerHeaderOverride,
} from '../../shared/providers/model-runtime.js'
import { providerFailureText } from '../../shared/providers/provider-failure.js'
import { broadcastToWindows } from './broadcast.js'
import { credentialStore, withCredentialErrorAsync } from './credentials.js'
import { createFileStore, type FileStore } from './file-store.js'
import { emitConfigChange } from './hooks/emit.js'
import {
  lookupCatalogModels,
  onModelCatalogUpdated,
  parseCatalogLookupRequest,
} from './model-catalog.js'
import { listProviderModels, parseModelListRequest } from './model-provider-list.js'
import { providerFetch, lastProviderFailure } from './provider-fetch.js'
import {
  deleteCachedProviderModels,
  providerModelsFingerprint,
  pruneStaleProviderModelsCache,
  readCachedProviderModels,
  recentListedModels,
  rememberListedModels,
  writeCachedProviderModels,
} from './provider-models-cache.js'

let store: FileStore<ModelProvider[]> | undefined
let releaseCatalogUpdates: (() => void) | undefined

const requireStore = () => {
  if (!store) {
    throw new Error('models were used before registerModelProviders() ran during startup')
  }

  return store
}

const snapshot = (): ModelProvidersState => {
  const state = requireStore().get()

  return { providers: state.value, error: state.error }
}

/** Reads the in-memory provider store when registered, avoiding repeated disk parses. */
export const cachedModelProviders = (): ModelProvider[] =>
  store ? store.get().value : readModelProviders()

/** Ids used by an orphaned secret must not be reused, or the new provider shows no key while a stale one exists. */
const reservedIds = () => {
  try {
    return credentialStore.list().map((entry) => entry.id)
  } catch {
    return []
  }
}

const savedAccount = (id?: string) =>
  id ? credentialStore.list().find((entry) => entry.id === id) : undefined

// Two providers may name the same secret on purpose: only the last user removes it.
const sharedByOthers = (providers: ModelProvider[], key: string | undefined, exceptId: string) =>
  key !== undefined &&
  providers.some((provider) => provider.id !== exceptId && provider.credentialId === key)

/**
 * Validates one draft, stores a key if it carries one, and writes the provider. The settings page
 * writes through here, so a provider named twice lands on one id; a new provider gets an id generated
 * from its name, which the caller needs back.
 */
const saveProviderDraft = async (
  value: unknown,
): Promise<{ id: string; state: ModelProvidersState }> =>
  withCredentialErrorAsync(async () => {
    const draft = parseProviderDraft(value)
    const providers = readModelProviders()
    const byId = new Map(providers.map((provider) => [provider.id, provider]))
    let id: string

    if (draft.id) {
      if (!byId.has(draft.id)) {
        throw new AppError('models.provider.notFound', { id: draft.id })
      }

      id = draft.id
    } else {
      id = createProviderId(draft.name, [...byId.keys(), ...reservedIds()])
    }

    const previous = byId.get(id)
    // A first key gets its own entry, named after the provider.
    const credentialId = previous?.credentialId ?? id
    let storedCredentialId = previous?.credentialId
    let account = savedAccount(storedCredentialId)
    let createdKey = false

    if (draft.auth === 'none' || draft.removeApiKey) {
      if (!sharedByOthers(providers, previous?.credentialId, id)) {
        if (previous?.credentialId) {
          await credentialStore.delete(previous.credentialId)
        }
      }

      storedCredentialId = undefined
      account = undefined
    } else if (draft.apiKey) {
      createdKey = !credentialStore.has(credentialId)
      account = await credentialStore.set(credentialId, draft.apiKey)
      storedCredentialId = credentialId
    }

    try {
      saveModelProvider(
        omitUndefined({
          id,
          name: draft.name,
          baseUrl: draft.baseUrl,
          protocol: draft.protocol,
          auth: draft.auth,
          models: draft.models,
          imageApi: draft.imageApi,
          decisionApi: draft.decisionApi,
          headers: draft.headers,
          website: draft.website,
          credentialId: storedCredentialId,
          disabled: draft.disabled === true ? true : undefined,
        }),
      )
    } catch (error) {
      // Only roll back a key this call introduced; an existing key may already be a replacement.
      if (createdKey) {
        await credentialStore.delete(credentialId)
      }

      throw error
    }

    const fingerprint = providerModelsFingerprint(draft, account)
    const listing = draft.apiKey ? providerModelsFingerprint(draft, draft.apiKey) : fingerprint
    const listed = recentListedModels(listing)

    if (listed) {
      writeCachedProviderModels(id, fingerprint, listed)
    } else {
      pruneStaleProviderModelsCache(id, fingerprint)
    }

    requireStore().reload()

    return { id, state: snapshot() }
  })

const deleteProviderById = async (id: string): Promise<ModelProvidersState> =>
  withCredentialErrorAsync(async () => {
    const providers = readModelProviders()
    const provider = providers.find((entry) => entry.id === id)

    if (!provider) {
      throw new AppError('models.provider.notFound', { id })
    }

    // The secret goes first: if that fails both sides stay intact and the delete can be retried.
    const credentialId = provider.credentialId

    if (credentialId && !sharedByOthers(providers, credentialId, id)) {
      await credentialStore.delete(credentialId)
    }

    deleteModelProvider(id)
    deleteCachedProviderModels(id)
    requireStore().reload()

    return snapshot()
  })

/** Enough of a reply to prove the path works, and small enough that the bill is invisible. */
const probeTokens = 16

/** A person is watching this one, so it gives up long before the chat's own connection timeout. */
const probeTimeoutMs = 10_000

const probePrompt = 'ping'

/**
 * One tiny request through the same runtime, fetch and protocol adapter a chat uses: a check that
 * took a different route would prove the wrong thing. A switched-off provider is probed as enabled,
 * and the key never leaves the main process.
 */
const testProviderById = async (id: string): Promise<ModelProviderTestResult> => {
  const provider = readModelProviders().find((entry) => entry.id === id)

  if (!provider) {
    throw new AppError('models.provider.notFound', { id })
  }

  // Prefer a chat probe; fall back to a classifier probe for decision-only providers.
  const chatDefinition = provider.models.find((model) => modelHasRole(model, 'chat'))
  const decisionDefinition = chatDefinition
    ? undefined
    : provider.models.find((model) => modelHasRole(model, 'decision'))

  if (!chatDefinition && !decisionDefinition) {
    return { ok: false, message: 'This provider has no chat or decision model to test.' }
  }

  const models = createModelRuntime([{ ...provider, disabled: false }], (entry) =>
    entry.credentialId ? credentialStore.get(entry.credentialId) : undefined,
  )
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), probeTimeoutMs)
  const started = Date.now()

  try {
    if (decisionDefinition) {
      const classifier = models.getModelOfType('classifier', provider.id, decisionDefinition.id)

      if (!classifier) {
        return { ok: false, message: 'This provider has no model to test.' }
      }

      const result = await models.classify(
        classifier,
        {
          state: { ping: true },
          questions: {
            ok: {
              type: 'bool',
              instructions: 'Answer true.',
              criteria: { true: 'always', false: 'never' },
            },
          },
        },
        {
          sessionId: randomUUID(),
          signal: controller.signal,
          fetch: providerFetch,
          ...providerHeaderOverride(provider.headers),
        },
      )

      if (controller.signal.aborted) {
        return {
          ok: false,
          message: new AppError('provider.timeout', { seconds: probeTimeoutMs / 1000 }).message,
        }
      }

      if (result.stopReason === 'error') {
        return {
          ok: false,
          message: providerFailureText({
            ...lastProviderFailure(controller.signal),
            message: result.errorMessage ?? new AppError('provider.rejected').message,
          }),
        }
      }

      return {
        ok: true,
        model: decisionDefinition.name || decisionDefinition.id,
        ms: Date.now() - started,
      }
    }

    const definition = chatDefinition!
    const model = models.getModel(provider.id, definition.id)

    if (!model) {
      return { ok: false, message: 'This provider has no model to test.' }
    }

    const stream = models.streamSimple(
      atEndpointPreset(model),
      { messages: [{ role: 'user', content: probePrompt, timestamp: started }] },
      {
        maxTokens: Math.min(probeTokens, model.maxTokens),
        sessionId: randomUUID(),
        signal: controller.signal,
        fetch: providerFetch,
        ...providerHeaderOverride(provider.headers),
      },
    )

    let final: AssistantMessage | undefined

    for await (const event of stream) {
      if (event.type === 'done') {
        final = event.message
      } else if (event.type === 'error') {
        final = event.error
      }
    }

    if (!final) {
      final = await stream.result()
    }

    // Our own abort reads as a user stop to the adapter, so it has to be answered before the stop
    // reason is read: otherwise a silent endpoint would count as a passing test.
    if (controller.signal.aborted) {
      return {
        ok: false,
        message: new AppError('provider.timeout', { seconds: probeTimeoutMs / 1000 }).message,
      }
    }

    if (final.stopReason === 'error') {
      return {
        ok: false,
        message: providerFailureText({
          ...lastProviderFailure(controller.signal),
          message: final.errorMessage ?? new AppError('provider.rejected').message,
        }),
      }
    }

    return { ok: true, model: definition.name || definition.id, ms: Date.now() - started }
  } catch (error) {
    return {
      ok: false,
      message: providerFailureText({
        ...lastProviderFailure(controller.signal),
        message: messageOf(error),
      }),
    }
  } finally {
    clearTimeout(timer)
  }
}

export const registerModelProviders = () => {
  const models = createFileStore(modelProvidersFile(), readModelProviders, [])
  store = models

  releaseCatalogUpdates?.()
  releaseCatalogUpdates = onModelCatalogUpdated(() => {
    broadcastToWindows(ipcChannels.models.catalogUpdated, null)
  })

  ipcMain.handle(ipcChannels.models.get, snapshot)

  models.subscribe((state) => {
    broadcastToWindows(ipcChannels.models.changed, {
      providers: state.value,
      error: state.error,
    } satisfies ModelProvidersState)
    emitConfigChange(modelProvidersFile())
  })

  ipcMain.handle(
    ipcChannels.models.save,
    async (_event, value: unknown) => (await saveProviderDraft(value)).state,
  )

  // A switch of its own instead of a full save: the settings list toggles a provider without opening
  // the editor, and sending the whole draft would rewrite fields the user never saw.
  ipcMain.handle(ipcChannels.models.setDisabled, (_event, id: unknown, disabled: unknown) => {
    const providerId = typeof id === 'string' ? id : ''
    const provider = readModelProviders().find((entry) => entry.id === providerId)

    if (!provider) {
      throw new AppError('models.provider.notFound', { id: providerId })
    }

    if (typeof disabled !== 'boolean') {
      throw new AppError('models.provider.disabledInvalid')
    }

    setModelProviderDisabled(provider, disabled)
    models.reload()

    return snapshot()
  })

  ipcMain.handle(ipcChannels.models.delete, (_event, value: unknown) =>
    deleteProviderById(typeof value === 'string' ? value : ''),
  )

  ipcMain.handle(ipcChannels.models.test, (_event, value: unknown) =>
    testProviderById(typeof value === 'string' ? value : ''),
  )

  // The form may not be saved yet, so the id names a stored key when one exists and the draft's own
  // key wins when the user has typed a replacement.
  ipcMain.handle(ipcChannels.models.list, async (_event, value: unknown) => {
    const request = parseModelListRequest(value)
    const saved = request.providerId
      ? cachedModelProviders().find((entry) => entry.id === request.providerId)
      : undefined
    const account = savedAccount(saved?.credentialId)
    let key: string | undefined

    if (request.auth === 'api-key' && !request.removeApiKey) {
      key = request.apiKey

      if (!key && saved?.credentialId) {
        key = await withCredentialErrorAsync(() => credentialStore.get(saved.credentialId!))
      }
    }

    const result = await listProviderModels(request, key, providerFetch)

    if (result.ok) {
      const identity = key ? (request.apiKey ?? account) : undefined
      const fingerprint = providerModelsFingerprint(request, identity)

      rememberListedModels(fingerprint, result.models)

      // Persist immediately when the form still points at the saved endpoint, even if the user closes without saving.
      if (saved && providerModelsFingerprint(saved, account) === fingerprint) {
        writeCachedProviderModels(saved.id, fingerprint, result.models)
      }
    }

    return result
  })

  ipcMain.handle(ipcChannels.models.cached, (_event, value: unknown) => {
    const providerId = typeof value === 'string' ? value.trim() : ''

    if (!providerId) {
      return []
    }

    const provider = cachedModelProviders().find((entry) => entry.id === providerId)

    if (!provider) {
      return []
    }

    return readCachedProviderModels(
      provider.id,
      providerModelsFingerprint(provider, savedAccount(provider.credentialId)),
    )
  })

  ipcMain.handle(ipcChannels.models.lookup, (_event, value: unknown) => {
    const request = parseCatalogLookupRequest(value)
    const providerId = request.hints?.providerId?.trim()

    if (providerId && (!request.hints?.baseUrl || !request.hints?.protocol)) {
      const saved = models.get().value.find((entry) => entry.id === providerId)
      if (saved) {
        return lookupCatalogModels({
          ...request,
          hints: {
            providerId,
            baseUrl: request.hints?.baseUrl ?? saved.baseUrl,
            protocol: request.hints?.protocol ?? saved.protocol,
          },
        })
      }
    }

    return lookupCatalogModels(request)
  })
}
