/**
 * The slice of the models.dev catalog the app reads: names, limits, prices and modalities the provider
 * form fills in. build/model-catalog.ts projects it at build time and ships it as a
 * `ModelCatalogPayload`, which `catalogOf` expands into the shapes below.
 */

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
