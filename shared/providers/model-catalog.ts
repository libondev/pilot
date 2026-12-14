/**
 * The slice of the models.dev catalog the app reads: names, limits, prices and modalities the provider
 * form fills in. build/model-catalog.ts projects it at build time and ships it as a
 * `ModelCatalogPayload`, which `catalogOf` expands into the shapes below.
 */

import { isRecord } from '../core/guards.js'

/**
 * Modalities exactly as the catalog publishes them ("text", "image", "pdf"…); a new one needs no
 * change here.
 */
export type ModelModalities = {
  readonly input: readonly string[]
  readonly output: readonly string[]
}

/** USD per million tokens. A model that never generates pictures needs no other rate. */
export type ModelCostRates = {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** The price of a model the catalog has never heard of: free until the user says otherwise. */
export const zeroModelCost: ModelCostRates = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
}

export type ModelCatalogEntry = {
  readonly name?: string
  /** Context window in tokens; absent when the catalog has no figure. */
  readonly context?: number
  readonly output?: number
  /** USD per million tokens; absent when the catalog publishes no pricing. */
  readonly cost?: ModelCostRates
  readonly modalities?: ModelModalities
}

export type ModelCatalogProvider = {
  /** Endpoint the provider publishes, used to recognise a base URL typed into the form. */
  readonly api?: string
  readonly models: Record<string, ModelCatalogEntry>
}

export type ModelCatalog = { readonly providers: Record<string, ModelCatalogProvider> }

/** A pool is skipped rather than an index into it; a published figure is never negative. */
export const noCatalogRef = -1

/**
 * A model as models.dev publishes it, and all this app reads of one. `@opencode-ai/models` ships the
 * same shape inside a module; `https://models.dev/api.json` serves it over the network.
 */
export type PublishedModel = {
  name?: string
  limit?: { context?: number; output?: number }
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number }
  modalities?: { input: readonly string[]; output: readonly string[] }
}

export type PublishedProvider = { api?: string; models: Record<string, PublishedModel> }

export type PublishedCatalog = Record<string, PublishedProvider>

const isRecordOrAbsent = (value: unknown): value is Record<string, unknown> | undefined =>
  value === undefined || isRecord(value)

const isNumberOrAbsent = (value: unknown) => value === undefined || Number.isFinite(value)

const isTextList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

/**
 * The parts of a listing the form reads: `name` is trimmed, the figures are arithmetic, the modality
 * lists are spread. A body that parses but says something else is not a catalog to replace a working
 * copy with.
 */
const isPublishedModel = (value: unknown) => {
  if (!isRecord(value) || !isRecordOrAbsent(value.limit) || !isRecordOrAbsent(value.cost)) {
    return false
  }

  return (
    (value.name === undefined || typeof value.name === 'string') &&
    isNumberOrAbsent(value.limit?.context) &&
    isNumberOrAbsent(value.limit?.output) &&
    isNumberOrAbsent(value.cost?.input) &&
    isNumberOrAbsent(value.cost?.output) &&
    isNumberOrAbsent(value.cost?.cache_read) &&
    isNumberOrAbsent(value.cost?.cache_write) &&
    (value.modalities === undefined ||
      (isRecord(value.modalities) &&
        isTextList(value.modalities.input) &&
        isTextList(value.modalities.output)))
  )
}

const isPublishedProvider = (value: unknown) =>
  isRecord(value) &&
  (value.api === undefined || typeof value.api === 'string') &&
  isRecord(value.models) &&
  Object.values(value.models).every(isPublishedModel)

/** Whether a served body is a catalog this app can read, in the types it reads it as. */
export const isPublishedCatalog = (value: unknown): value is PublishedCatalog =>
  isRecord(value) && Object.values(value).every(isPublishedProvider)

/**
 * models.dev writes `0` where a figure does not apply — a picture request has no window, a decision
 * model no output budget. Taken literally it reaches the form as a limit the save rejects as
 * non-positive, so it is read as the absence it means.
 */
const publishedLimit = (value: number | undefined) =>
  value !== undefined && value > 0 ? value : noCatalogRef

/** Hands out an offset per distinct value, so a figure published by 900 providers is stored once. */
const poolOf = <T>() => {
  const offsets = new Map<string, number>()
  const values: T[] = []

  return {
    values,
    ref(value: T) {
      const key = JSON.stringify(value)
      const known = offsets.get(key)

      if (known !== undefined) {
        return known
      }

      offsets.set(key, values.length)
      values.push(value)

      return values.length - 1
    },
  }
}

/**
 * The published catalog reduced to what the form reads: limits, price and modalities per model, and
 * each distinct value held once. The same model listed by forty gateways costs one listing.
 */
export const projectCatalog = (providers: PublishedCatalog): ModelCatalogPayload => {
  const names = poolOf<string>()
  const ids = poolOf<string>()
  const limits = poolOf<number[]>()
  const costs = poolOf<number[]>()
  const modalities = poolOf<string[][]>()
  const shipped: [string, string, number[]][] = []

  for (const [providerId, provider] of Object.entries(providers)) {
    const rows: number[] = []

    for (const [modelId, model] of Object.entries(provider.models)) {
      rows.push(
        ids.ref(modelId),
        model.name === undefined ? noCatalogRef : names.ref(model.name),
        limits.ref([publishedLimit(model.limit?.context), publishedLimit(model.limit?.output)]),
        model.cost
          ? costs.ref([
              model.cost.input ?? 0,
              model.cost.output ?? 0,
              model.cost.cache_read ?? 0,
              model.cost.cache_write ?? 0,
            ])
          : noCatalogRef,
        model.modalities === undefined
          ? noCatalogRef
          : modalities.ref([[...model.modalities.input], [...model.modalities.output]]),
      )
    }

    shipped.push([providerId, provider.api ?? '', rows])
  }

  return {
    n: names.values,
    i: ids.values,
    l: limits.values,
    c: costs.values,
    m: modalities.values,
    p: shipped,
  }
}

/**
 * The catalog as it ships: the same listings, but each repeated string, price and modality list is
 * held once and referenced by offset. Written out as nested objects the catalog repeats its own key
 * names and its most common figures thousands of times over.
 */
export type ModelCatalogPayload = {
  /** Display names, referenced by the second slot of a row. */
  readonly n: readonly string[]
  /** Model ids, referenced by the first slot of a row. */
  readonly i: readonly string[]
  /** `[context, output]`, each `noCatalogRef` where the catalog publishes no figure. */
  readonly l: readonly (readonly number[])[]
  /** `[input, output, cacheRead, cacheWrite]` USD per million tokens. */
  readonly c: readonly (readonly number[])[]
  /** `[input, output]` modality lists; the catalog uses only a handful of distinct ones. */
  readonly m: readonly (readonly (readonly string[])[])[]
  /** Per provider `[id, endpoint, rows]`, an empty endpoint standing for one the catalog omits. */
  readonly p: readonly (readonly [string, string, readonly number[]])[]
}

/** How many refs a listing takes in the flat row list of its provider. */
const rowWidth = 5

/**
 * One object per published value, not one per listing: a price or modality list most gateways agree
 * on would otherwise be rebuilt thousands of times, and the index keeps every entry alive.
 */
const poolsOf = (payload: ModelCatalogPayload) => {
  const costs = new Map<number, ModelCostRates>()
  const modalities = new Map<number, ModelModalities>()

  return {
    cost(ref: number) {
      let cost = costs.get(ref)

      if (!cost) {
        const [input, output, cacheRead, cacheWrite] = payload.c[ref]

        cost = { input, output, cacheRead, cacheWrite }
        costs.set(ref, cost)
      }

      return cost
    },
    modalities(ref: number) {
      let published = modalities.get(ref)

      if (!published) {
        const [input, output] = payload.m[ref]

        published = { input: [...input], output: [...output] }
        modalities.set(ref, published)
      }

      return published
    },
  }
}

const entryOfRow = (
  payload: ModelCatalogPayload,
  pools: ReturnType<typeof poolsOf>,
  rows: readonly number[],
  at: number,
) => {
  const entry: {
    name?: string
    context?: number
    output?: number
    cost?: ModelCostRates
    modalities?: ModelModalities
  } = {}
  const [context, output] = payload.l[rows[at + 2]]

  if (context !== noCatalogRef) {
    entry.context = context
  }

  if (output !== noCatalogRef) {
    entry.output = output
  }

  const name = rows[at + 1]

  if (name !== noCatalogRef) {
    entry.name = payload.n[name]
  }

  const cost = rows[at + 3]

  if (cost !== noCatalogRef) {
    entry.cost = pools.cost(cost)
  }

  const modalities = rows[at + 4]

  if (modalities !== noCatalogRef) {
    entry.modalities = pools.modalities(modalities)
  }

  return entry
}

/** Expands the shipped payload back into the listing shape the lookups are written against. */
export const catalogOf = (payload: ModelCatalogPayload): ModelCatalog => {
  const providers: Record<string, ModelCatalogProvider> = {}
  const pools = poolsOf(payload)

  for (const [providerId, api, rows] of payload.p) {
    const models: Record<string, ModelCatalogEntry> = {}

    for (let at = 0; at < rows.length; at += rowWidth) {
      models[payload.i[rows[at]]] = entryOfRow(payload, pools, rows, at)
    }

    providers[providerId] = api ? { api, models } : { models }
  }

  return { providers }
}
