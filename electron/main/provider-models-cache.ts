import type {
  ModelProviderAuth,
  ModelProviderProtocol,
  ProviderHeaders,
  RemoteModel,
} from '../../shared/providers/model-provider-schema.js'
import { createHash } from 'node:crypto'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { dataPath, readJson, writeTextAtomically } from '../../shared/storage/json-file.js'
import { logWarn } from './log.js'

const cacheFileName = 'cache/provider-models.json'
const cacheVersion = 1
const maxRecentListings = 20

export type ProviderModelsEndpoint = {
  baseUrl: string
  protocol: ModelProviderProtocol
  auth: ModelProviderAuth
  headers?: ProviderHeaders
}

type ProviderModelsCacheEntry = {
  fingerprint: string
  updatedAt: number
  models: RemoteModel[]
}

type ProviderModelsCacheFile = {
  version: typeof cacheVersion
  providers: Record<string, ProviderModelsCacheEntry>
}

export const providerModelsCacheFile = () => dataPath(cacheFileName)

const compareHeaderKeys = ([a]: [string, string], [b]: [string, string]) => {
  if (a === b) {
    return 0
  }

  return a < b ? -1 : 1
}

export const providerModelsFingerprint = (
  endpoint: ProviderModelsEndpoint,
  account?: { id: string; updatedAt: string } | string,
): string => {
  const baseUrl = endpoint.baseUrl.trim().replace(/\/+$/, '')
  const headers = endpoint.headers ? Object.entries(endpoint.headers).sort(compareHeaderKeys) : []

  // Typed keys identify unsaved listings only. On disk a saved key is identified by its revision.
  const identity = typeof account === 'object' ? [account.id, account.updatedAt] : account
  return createHash('sha256')
    .update(JSON.stringify([baseUrl, endpoint.protocol, endpoint.auth, headers, identity]))
    .digest('hex')
}

let loadedPath: string | undefined
let cacheData: ProviderModelsCacheFile | undefined

// Tracks listings fetched before a new provider or edited endpoint is saved so save can persist them.
const recentListings = new Map<string, RemoteModel[]>()

const emptyCache = (): ProviderModelsCacheFile => ({
  version: cacheVersion,
  providers: {},
})

const isRemoteModelEntry = (value: unknown): value is RemoteModel =>
  isRecord(value) && typeof value.id === 'string' && value.id.trim().length > 0

const parseCacheFile = (raw: unknown): ProviderModelsCacheFile => {
  if (!isRecord(raw) || raw.version !== cacheVersion || !isRecord(raw.providers)) {
    return emptyCache()
  }

  const providers: Record<string, ProviderModelsCacheEntry> = {}

  for (const [id, entry] of Object.entries(raw.providers)) {
    if (
      isRecord(entry) &&
      typeof entry.fingerprint === 'string' &&
      typeof entry.updatedAt === 'number' &&
      Number.isFinite(entry.updatedAt) &&
      Array.isArray(entry.models)
    ) {
      providers[id] = {
        fingerprint: entry.fingerprint,
        updatedAt: entry.updatedAt,
        models: entry.models.filter(isRemoteModelEntry),
      }
    }
  }

  return { version: cacheVersion, providers }
}

const loadCache = (): ProviderModelsCacheFile => {
  const file = providerModelsCacheFile()

  if (loadedPath === file && cacheData) {
    return cacheData
  }

  loadedPath = file

  try {
    const raw = readJson<unknown>(file)
    cacheData = raw === undefined ? emptyCache() : parseCacheFile(raw)
  } catch (error) {
    logWarn('models', 'the cached provider models could not be read', messageOf(error))
    cacheData = emptyCache()
  }

  return cacheData
}

const saveCache = (next: ProviderModelsCacheFile) => {
  const file = providerModelsCacheFile()
  loadedPath = file
  cacheData = next

  try {
    writeTextAtomically(file, JSON.stringify(next))
  } catch (error) {
    logWarn('models', 'the cached provider models could not be written', messageOf(error))
  }
}

export const readCachedProviderModels = (
  providerId: string,
  fingerprint: string,
): RemoteModel[] => {
  const entry = loadCache().providers[providerId]

  if (!entry || entry.fingerprint !== fingerprint) {
    return []
  }

  return [...entry.models]
}

export const writeCachedProviderModels = (
  providerId: string,
  fingerprint: string,
  models: readonly RemoteModel[],
) => {
  const current = loadCache()

  saveCache({
    version: cacheVersion,
    providers: {
      ...current.providers,
      [providerId]: {
        fingerprint,
        updatedAt: Date.now(),
        models: [...models],
      },
    },
  })
}

export const deleteCachedProviderModels = (providerId: string) => {
  const current = loadCache()

  if (!(providerId in current.providers)) {
    return
  }

  const { [providerId]: _removed, ...rest } = current.providers

  saveCache({ version: cacheVersion, providers: rest })
}

export const pruneStaleProviderModelsCache = (providerId: string, fingerprint: string) => {
  const entry = loadCache().providers[providerId]

  if (entry && entry.fingerprint !== fingerprint) {
    deleteCachedProviderModels(providerId)
  }
}

export const rememberListedModels = (fingerprint: string, models: readonly RemoteModel[]) => {
  recentListings.delete(fingerprint)
  recentListings.set(fingerprint, [...models])

  if (recentListings.size > maxRecentListings) {
    const oldest = recentListings.keys().next().value

    if (oldest !== undefined) {
      recentListings.delete(oldest)
    }
  }
}

export const recentListedModels = (fingerprint: string): RemoteModel[] | undefined => {
  const models = recentListings.get(fingerprint)

  return models ? [...models] : undefined
}

export const resetProviderModelsCacheForTest = () => {
  loadedPath = undefined
  cacheData = undefined
  recentListings.clear()
}
