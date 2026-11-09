import type {
  ModelProvider,
  ModelProvidersState,
  ModelProviderTestFailure,
  ModelProviderTestResult,
} from '../../shared/providers/model-provider-schema.js'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { ipcMain } from 'electron'
import { AppError } from '../../shared/core/app-error.js'
import { messageOf } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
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
  createModelRuntime,
  providerHeaderOverride,
} from '../../shared/providers/model-runtime.js'
import { broadcastToWindows } from './broadcast.js'
import { credentialStore, withCredentialErrorAsync } from './credentials.js'
import { createFileStore, type FileStore } from './file-store.js'
import { providerFetch } from './provider-fetch.js'

let store: FileStore<ModelProvider[]> | undefined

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

// Ids used by an orphaned secret must not be handed out again, or the new provider would appear to
// have no key while a stale one still exists in secrets.json.
const reservedIds = () => {
  try {
    return credentialStore.list().map((entry) => entry.id)
  } catch {
    return []
  }
}

// Two providers may name the same secret on purpose, so dropping one of them must not take the
// entry away from the others; only the last user removes it.
const sharedByOthers = (providers: ModelProvider[], key: string | undefined, exceptId: string) =>
  key !== undefined &&
  providers.some((provider) => provider.id !== exceptId && provider.credentialId === key)

/**
 * Validates one draft, stores a key if it carries one, and writes the provider. Returns the id it
 * landed on, because a new provider gets one generated from its name. The settings page writes
 * through here, so a provider named twice lands on one id.
 */
export const saveProviderDraft = async (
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
    // An existing provider keeps writing to the entry it names; a key saved for the first time
    // gets its own entry, named after the provider.
    const credentialId = previous?.credentialId ?? id
    let storedCredentialId = previous?.credentialId
    let createdKey = false

    if (draft.auth === 'none' || draft.removeApiKey) {
      // Switching to a keyless provider, or removing the key, owns no secret any more
      if (!sharedByOthers(providers, previous?.credentialId, id)) {
        if (previous?.credentialId) {
          await credentialStore.delete(previous.credentialId)
        }
      }

      storedCredentialId = undefined
    } else if (draft.apiKey) {
      createdKey = !credentialStore.has(credentialId)
      await credentialStore.set(credentialId, draft.apiKey)
      storedCredentialId = credentialId
    }

    try {
      saveModelProvider({
        id,
        name: draft.name,
        baseUrl: draft.baseUrl,
        protocol: draft.protocol,
        auth: draft.auth,
        models: draft.models,
        ...(draft.thinkingParams ? { thinkingParams: draft.thinkingParams } : {}),
        ...(draft.headers ? { headers: draft.headers } : {}),
        ...(storedCredentialId ? { credentialId: storedCredentialId } : {}),
        ...(draft.disabled === true ? { disabled: true } : {}),
      })
    } catch (error) {
      // Only roll back a key this call introduced; an existing key may already be a replacement.
      if (createdKey) {
        await credentialStore.delete(credentialId)
      }

      throw error
    }

    requireStore().reload()

    return { id, state: snapshot() }
  })

/** Removes a provider and the key nobody else names, whoever asked for the delete. */
export const deleteProviderById = async (id: string): Promise<ModelProvidersState> =>
  withCredentialErrorAsync(async () => {
    const providers = readModelProviders()
    const provider = providers.find((entry) => entry.id === id)

    if (!provider) {
      throw new AppError('models.provider.notFound', { id })
    }

    // The secret goes first: if that fails both sides stay intact and the delete can be retried.
    // A shared entry survives while another provider still names it.
    const credentialId = provider.credentialId

    if (credentialId && !sharedByOthers(providers, credentialId, id)) {
      await credentialStore.delete(credentialId)
    }

    deleteModelProvider(id)
    requireStore().reload()

    return snapshot()
  })

/**
 * pi keeps the provider's HTTP status in the sentence, as `<status>: <body>` or with a provider
 * prefix, so the first four-hundred code is the status the request ended with.
 */
const statusIn = (text: string) => {
  const match = /[^\d]?([45]\d{2})(?=[\s:)]|$)/.exec(text)

  return match ? Number(match[1]) : undefined
}

/**
 * The provider's own sentence is what the user reads; this only says whose problem it is. A
 * region block or an exhausted quota is named because no field in the form can fix it, while an
 * unclassified failure stays on the raw sentence instead of guessing.
 */
const testFailureReason = (message: string): ModelProviderTestFailure | undefined => {
  const text = message.toLowerCase()
  const status = statusIn(text)

  if (
    /unsupported_country_region_territory|country, region, or territory not supported/.test(text)
  ) {
    return 'region'
  }

  if (
    /insufficient_quota|exceeded your current quota|credit balance|billing|out of credits/.test(
      text,
    )
  ) {
    return 'quota'
  }

  if (status === 429 || /rate limit|too many requests/.test(text)) {
    return 'rate'
  }

  if (
    /model[_ ]not[_ ]found|no such model|model .*(not found|does not exist|not exist)/.test(text)
  ) {
    return 'model'
  }

  if (
    status === 401 ||
    status === 403 ||
    /invalid[_ ]api[_ ]key|incorrect api key|unauthorized|authentication|permission denied|not authorized/.test(
      text,
    )
  ) {
    return 'auth'
  }

  if (status === 404) {
    return 'endpoint'
  }

  if (status !== undefined && status >= 500) {
    return 'provider'
  }

  if (
    /econnrefused|enotfound|econnreset|etimedout|fetch failed|network error|socket hang up|getaddrinfo|certificate/.test(
      text,
    )
  ) {
    return 'network'
  }

  return undefined
}

/** Enough of a reply to prove the path works, and small enough that the bill is invisible. */
const probeTokens = 16

/** A person is watching this one, so it gives up long before the chat's own connection timeout. */
const probeTimeoutMs = 10_000

const probePrompt = 'ping'

/**
 * One tiny request through the same runtime, fetch and protocol adapter a chat uses: a check that
 * took a different route would prove the wrong thing. A switched-off provider is probed as enabled —
 * deciding whether to switch it back on is the reason to test it. The key never leaves the main
 * process; only the provider's own sentence comes back.
 */
export const testProviderById = async (id: string): Promise<ModelProviderTestResult> => {
  const provider = readModelProviders().find((entry) => entry.id === id)

  if (!provider) {
    throw new AppError('models.provider.notFound', { id })
  }

  const definition = provider.models[0]

  if (!definition) {
    return { ok: false, message: 'This provider has no model to test.' }
  }

  const models = createModelRuntime([{ ...provider, disabled: false }], (entry) =>
    entry.credentialId ? credentialStore.get(entry.credentialId) : undefined,
  )
  const model = models.getModel(provider.id, definition.id)

  if (!model) {
    return { ok: false, message: 'This provider has no model to test.' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), probeTimeoutMs)
  const started = Date.now()

  try {
    const stream = models.streamSimple(
      model,
      { messages: [{ role: 'user', content: probePrompt, timestamp: started }] },
      {
        maxTokens: Math.min(probeTokens, model.maxTokens),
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
        message: `No answer within ${probeTimeoutMs / 1000}s.`,
        reason: 'timeout',
      }
    }

    if (final.stopReason === 'error') {
      const message = final.errorMessage ?? 'The provider rejected the request.'

      return { ok: false, message, reason: testFailureReason(message) }
    }

    return { ok: true, model: definition.name || definition.id, ms: Date.now() - started }
  } catch (error) {
    const message = messageOf(error)

    return { ok: false, message, reason: testFailureReason(message) }
  } finally {
    clearTimeout(timer)
  }
}

export const registerModelProviders = () => {
  const models = createFileStore(modelProvidersFile(), readModelProviders, [])
  store = models

  ipcMain.handle(ipcChannels.models.get, snapshot)

  models.subscribe((state) =>
    broadcastToWindows(ipcChannels.models.changed, {
      providers: state.value,
      error: state.error,
    } satisfies ModelProvidersState),
  )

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
}
