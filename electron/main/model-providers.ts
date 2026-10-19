import type { ModelProvider, ModelProvidersState } from '../../shared/model-provider-schema.js'
import { BrowserWindow, ipcMain } from 'electron'
import { AppError } from '../../shared/app-error.js'
import {
  createProviderId,
  deleteModelProvider,
  modelProvidersFile,
  parseProviderDraft,
  readModelProviders,
  saveModelProvider,
} from '../../shared/model-providers.js'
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

export const registerModelProviders = () => {
  const models = createFileStore(modelProvidersFile(), readModelProviders, [])
  store = models

  ipcMain.handle('models:get', snapshot)

  models.subscribe((state) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('models:changed', {
          providers: state.value,
          error: state.error,
        } satisfies ModelProvidersState)
      }
    }
  })

  ipcMain.handle('models:save', (_event, value: unknown) =>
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
      let credential = previous?.credential
      let createdKey = false

      if (draft.auth === 'none') {
        // Switching to a keyless provider owns no secret; keep secrets.json free of an orphan.
        credentialStore.delete(id)
        credential = undefined
      } else if (draft.removeApiKey) {
        credentialStore.delete(id)
        credential = undefined
      } else if (draft.apiKey) {
        credentialStore.set(id, draft.apiKey)
        createdKey = !previous?.credential
        credential = id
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
          credentialStore.delete(id)
        }

        throw error
      }

      models.reload()

      return snapshot()
    }),
  )

  ipcMain.handle('models:delete', (_event, value: unknown) =>
    withCredentialError(() => {
      const id = typeof value === 'string' ? value : ''
      const providers = readModelProviders()

      if (!providers.some((provider) => provider.id === id)) {
        throw new AppError('models.provider.notFound', { id })
      }

      // The secret goes first: if that fails both sides stay intact and the delete can be retried.
      credentialStore.delete(id)
      deleteModelProvider(id)
      models.reload()

      return snapshot()
    }),
  )
}
