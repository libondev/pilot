import type {
  ModelCatalogEntry,
  ModelCatalogLookupRequest,
  ModelCatalogPayload,
  ModelLookupHints,
} from '../../shared/providers/model-catalog.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import {
  compileCatalog,
  isCatalogPayload,
  lookupCatalogEntry,
} from '../../shared/providers/model-catalog.js'
import { isModelProviderProtocol } from '../../shared/providers/model-provider-schema.js'
import { dataPath, readJson, writeTextAtomically } from '../../shared/storage/json-file.js'
import { logInfo, logWarn } from './log.js'

// `?type=all` includes decision and image models omitted from the default chat-only feed.
const catalogUrl = 'https://models.dev/api.json?type=all'
const catalogCacheVersion = 2
const requestTimeoutMs = 120_000
/** Prevents repeated requests when users enter local/custom models absent from models.dev. */
const refreshCooldownMs = 15 * 60 * 1000
/** Caps how long a cache-miss lookup waits for a refresh before returning fallback data. */
const missWaitMs = 8_000

const catalogFile = () => dataPath('cache/model-catalog.json')

type CatalogCache = { version: number; etag?: string; payload: ModelCatalogPayload }
export type RefreshOutcome = 'updated' | 'unchanged' | 'failed'

let cache: CatalogCache | undefined
let cacheLoaded = false
let builtin: Promise<ModelCatalogPayload> | undefined
let userAgent = 'Pilot (+https://github.com/libondev/pilot)'
let inFlight: Promise<RefreshOutcome> | undefined
let lastRefreshAttempt = 0
const catalogListeners = new Set<() => void>()

/** Runs after an on-miss refresh replaces the local copy; returns the unsubscribe. */
export const onModelCatalogUpdated = (listener: () => void) => {
  catalogListeners.add(listener)

  return () => {
    catalogListeners.delete(listener)
  }
}

const announceCatalogUpdated = () => {
  for (const listener of catalogListeners) {
    try {
      listener()
    } catch (error) {
      logWarn('models', 'a model catalog update listener failed', messageOf(error))
    }
  }
}

const readCache = () => {
  if (!cacheLoaded) {
    cacheLoaded = true
    try {
      const stored = readJson<CatalogCache>(catalogFile())
      if (stored && stored.version === catalogCacheVersion && isCatalogPayload(stored.payload)) {
        cache = stored
      }
    } catch (error) {
      logWarn('models', 'the cached model catalog could not be read', messageOf(error))
    }
  }
  return cache
}

const loadBuiltin = (): Promise<ModelCatalogPayload> => {
  builtin ??= import('virtual:model-catalog').then((mod) => mod.default)
  return builtin
}

export const modelCatalogPayload = () => readCache()?.payload

export const setModelCatalogClient = (version: string) => {
  userAgent = `Pilot/${version} (+https://github.com/libondev/pilot)`
}

const check = async (): Promise<RefreshOutcome> => {
  const current = readCache()
  try {
    const response = await fetch(catalogUrl, {
      headers: {
        'user-agent': userAgent,
        ...(current?.etag ? { 'if-none-match': current.etag } : {}),
      },
      signal: AbortSignal.timeout(requestTimeoutMs),
    })
    if (response.status === 304) {
      return 'unchanged'
    }
    if (!response.ok) {
      logWarn('models', 'the model catalog server refused the check', { status: response.status })
      return 'failed'
    }
    const payload = compileCatalog(await response.json())
    if (!payload) {
      logWarn('models', 'the model catalog server answered with a shape this app cannot read')
      return 'failed'
    }
    const etag = response.headers.get('etag')
    const next: CatalogCache = { version: catalogCacheVersion, ...(etag ? { etag } : {}), payload }
    writeTextAtomically(catalogFile(), JSON.stringify(next))
    cache = next
    cacheLoaded = true
    logInfo('models', 'the model catalog was refreshed', {
      models: Object.keys(payload.models).length,
    })
    announceCatalogUpdated()
    return 'updated'
  } catch (error) {
    logWarn('models', 'the model catalog could not be refreshed', messageOf(error))
    return 'failed'
  }
}

export const refreshModelCatalog = () => {
  inFlight ??= check().finally(() => {
    lastRefreshAttempt = Date.now()
    inFlight = undefined
  })
  return inFlight
}

const waitAtMost = (work: Promise<RefreshOutcome>, ms: number) =>
  new Promise<RefreshOutcome | 'timeout'>((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), ms)
    void work.then((outcome) => {
      clearTimeout(timer)
      resolve(outcome)
    })
  })

const lookupLocal = async (
  ids: readonly string[],
  hints: ModelLookupHints | undefined,
): Promise<(ModelCatalogEntry | null)[]> => {
  const disk = readCache()?.payload
  let builtinPayload: ModelCatalogPayload | undefined
  const results: (ModelCatalogEntry | null)[] = []

  for (const id of ids) {
    const trimmed = id.trim()
    if (!trimmed) {
      results.push(null)
      continue
    }
    let entry = disk ? lookupCatalogEntry(disk, trimmed, hints) : undefined
    if (!entry) {
      builtinPayload ??= await loadBuiltin()
      entry = lookupCatalogEntry(builtinPayload, trimmed, hints)
    }
    results.push(entry ?? null)
  }

  return results
}

/**
 * Looks up model metadata from the disk cache and built-in snapshot.
 * Only fetches models.dev on a local miss when `refreshOnMiss` is set and outside cooldown.
 */
export const lookupCatalogModels = async (
  request: ModelCatalogLookupRequest,
  options: { cooldownMs?: number; waitMs?: number } = {},
): Promise<(ModelCatalogEntry | null)[]> => {
  const results = await lookupLocal(request.ids, request.hints)
  const hasMiss = request.ids.some((id, index) => id.trim().length > 0 && results[index] === null)

  if (!request.refreshOnMiss || !hasMiss) {
    return results
  }

  const cooldownMs = options.cooldownMs ?? refreshCooldownMs
  if (!inFlight && lastRefreshAttempt > 0 && Date.now() - lastRefreshAttempt < cooldownMs) {
    return results
  }

  const outcome = await waitAtMost(refreshModelCatalog(), options.waitMs ?? missWaitMs)
  if (outcome !== 'updated') {
    return results
  }

  const refreshed = readCache()?.payload
  if (!refreshed) {
    return results
  }

  return results.map((existing, index) => {
    if (existing) {
      return existing
    }
    const id = request.ids[index]?.trim() ?? ''
    return id ? (lookupCatalogEntry(refreshed, id, request.hints) ?? null) : null
  })
}

export const parseCatalogLookupRequest = (value: unknown): ModelCatalogLookupRequest => {
  if (!isRecord(value) || !Array.isArray(value.ids)) {
    return { ids: [] }
  }

  const ids = value.ids.filter((item): item is string => typeof item === 'string')
  const rawHints = isRecord(value.hints) ? value.hints : undefined
  const providerId = typeof rawHints?.providerId === 'string' ? rawHints.providerId : undefined
  const baseUrl = typeof rawHints?.baseUrl === 'string' ? rawHints.baseUrl : undefined
  const protocol = isModelProviderProtocol(rawHints?.protocol) ? rawHints.protocol : undefined

  return {
    ids,
    hints: providerId || baseUrl || protocol ? { providerId, baseUrl, protocol } : undefined,
    refreshOnMiss: value.refreshOnMiss === true,
  }
}
