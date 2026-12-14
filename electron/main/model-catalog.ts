import type { ModelCatalogPayload } from '../../shared/providers/model-catalog.js'
import { messageOf } from '../../shared/core/guards.js'
import { isPublishedCatalog, projectCatalog } from '../../shared/providers/model-catalog.js'
import { dataPath, readJson, writeTextAtomically } from '../../shared/storage/json-file.js'
import { logInfo, logWarn } from './log.js'

/**
 * A fresher copy of the catalog `virtual:model-catalog` froze at build time, kept beside the settings
 * and pulled when the form lists models — nothing here runs on a timer.
 */

const catalogUrl = 'https://models.dev/api.json'

/** Under a megabyte compressed: the transfer is what takes the time here, not the connection. */
const requestTimeoutMs = 120_000

const defaultUserAgent = 'Pilot (+https://github.com/libondev/pilot)'

const catalogFile = () => dataPath('model-catalog.json')

type CatalogCache = {
  /** What the server answered with last time, so an unchanged file costs one 304. */
  etag?: string
  payload: ModelCatalogPayload
}

export type RefreshOutcome = 'updated' | 'unchanged' | 'failed'

let cache: CatalogCache | undefined
let loaded = false
let userAgent = defaultUserAgent
let inFlight: Promise<RefreshOutcome> | undefined
let updated: (() => void) | undefined

/** The copy on disk, read once and then kept; a file that does not parse is a miss, not a dead end. */
const readCache = () => {
  if (!loaded) {
    loaded = true

    try {
      cache = readJson<CatalogCache>(catalogFile())
    } catch (error) {
      // The file is this app's own cache, so a broken one is refetched and replaced by the next write
      logWarn('models', 'the cached model catalog could not be read', messageOf(error))
    }
  }

  return cache
}

/** The copy the form reads; absent until a check has ever succeeded on this machine. */
export const modelCatalogPayload = () => readCache()?.payload

/** Told once per refresh that replaced the copy, however many callers were waiting on that request. */
export const setModelCatalogListener = (listener: () => void) => {
  updated = listener
}

/** Written before it is remembered: a failed write must not leave a copy only this process can see. */
const save = (next: CatalogCache) => {
  writeTextAtomically(catalogFile(), JSON.stringify(next))
  cache = next
  loaded = true
}

/** An unnamed `node` client is what a gateway cannot tell apart, campaign for or contact. */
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

    // A rate limit and a shielding challenge are both the server asking for less traffic: the next
    // click on the list asks again, so nothing is retried here
    if (!response.ok) {
      logWarn('models', 'the model catalog server refused the check', { status: response.status })

      return 'failed'
    }

    const published: unknown = await response.json()

    // The copy the form reads is replaced only by a body it can actually read
    if (!isPublishedCatalog(published)) {
      logWarn('models', 'the model catalog server answered with a shape this app cannot read')

      return 'failed'
    }

    const etag = response.headers.get('etag')

    // Projected before it is written, so a truncated download never becomes the catalog the form reads
    save({ ...(etag ? { etag } : {}), payload: projectCatalog(published) })
    logInfo('models', 'the model catalog was refreshed', {
      providers: Object.keys(published).length,
    })
    updated?.()

    return 'updated'
  } catch (error) {
    logWarn('models', 'the model catalog could not be refreshed', messageOf(error))

    return 'failed'
  }
}

/** Two clicks while one check is out share its answer instead of sending a second request. */
export const refreshModelCatalog = () => {
  inFlight ??= check().finally(() => {
    inFlight = undefined
  })

  return inFlight
}
