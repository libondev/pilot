/**
 * The slice of the models.dev catalog the app reads: names, limits, prices and modalities the provider
 * form fills in. build/model-catalog.ts projects it at build time and the renderer receives this shape.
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

/** The catalog's cost spelling; an absent cache price is free, not unknown. */
export const modelCostRatesOf = (
  cost:
    | {
        readonly input?: number
        readonly output?: number
        readonly cache_read?: number
        readonly cache_write?: number
      }
    | undefined,
): ModelCostRates | undefined =>
  cost
    ? {
        input: cost.input ?? 0,
        output: cost.output ?? 0,
        cacheRead: cost.cache_read ?? 0,
        cacheWrite: cost.cache_write ?? 0,
      }
    : undefined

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
