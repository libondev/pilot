import type {
  ModelProvider,
  ModelProvidersState,
} from '../../shared/providers/model-provider-schema.js'
import { ipcMain } from 'electron'
import { AppError } from '../../shared/core/app-error.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import {
  createProviderId,
  deleteModelProvider,
  modelProvidersFile,
  parseProviderDraft,
  readModelProviders,
  saveModelProvider,
} from '../../shared/providers/model-providers.js'
import { broadcastToWindows } from './broadcast.js'
import { credentialStore, withCredentialError } from './credentials.js'
import { createFileStore, type FileStore } from './file-store.js'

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
  providers.some((provider) => provider.id !== exceptId && provider.credential === key)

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

  ipcMain.handle(ipcChannels.models.save, (_event, value: unknown) =>
    withCredentialError(() => {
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
      const credentialId = previous?.credential ?? id
      let credential = previous?.credential
      let createdKey = false

      if (draft.auth === 'none' || draft.removeApiKey) {
        // Switching to a keyless provider, or removing the key, owns no secret any more
        if (!sharedByOthers(providers, previous?.credential, id)) {
          if (previous?.credential) {
            credentialStore.delete(previous.credential)
          }
        }

        credential = undefined
      } else if (draft.apiKey) {
        createdKey = !credentialStore.has(credentialId)
        credentialStore.set(credentialId, draft.apiKey)
        credential = credentialId
      }

      try {
        saveModelProvider({
          id,
          name: draft.name,
          baseUrl: draft.baseUrl,
          protocol: draft.protocol,
          auth: draft.auth,
          models: draft.models,
          ...(credential ? { credential } : {}),
        })
      } catch (error) {
        // Only roll back a key this call introduced; an existing key may already be a replacement.
        if (createdKey) {
          credentialStore.delete(credentialId)
        }

        throw error
      }

      models.reload()

      return snapshot()
    }),
  )

  ipcMain.handle(ipcChannels.models.delete, (_event, value: unknown) =>
    withCredentialError(() => {
      const id = typeof value === 'string' ? value : ''
      const providers = readModelProviders()
      const provider = providers.find((entry) => entry.id === id)

      if (!provider) {
        throw new AppError('models.provider.notFound', { id })
      }

      // The secret goes first: if that fails both sides stay intact and the delete can be retried.
      // A shared entry survives while another provider still names it.
      const credentialId = provider.credential

      if (credentialId && !sharedByOthers(providers, credentialId, id)) {
        credentialStore.delete(credentialId)
      }

      deleteModelProvider(id)
      models.reload()

      return snapshot()
    }),
  )
}
