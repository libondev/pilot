/**
 * The slice of the models.dev catalog the app reads: the limits, prices and modalities the provider
 * form fills in. The package ships the whole catalog - benchmarks, links, release dates - so the
 * projection happens at build time (build/model-catalog.ts) and the renderer receives this shape.
 */
/**
 * Input and output modalities exactly as the catalog publishes them ("text", "image", "pdf",
 * "video"…), so a modality appearing there needs no change on this side.
 */
export type ModelModalities = {
  readonly input: readonly string[]
  readonly output: readonly string[]
}

/**
 * What a request is priced at, in USD per million tokens. The four figures are exactly the ones
 * pi prices a request with, so a catalog entry and a saved model carry the same shape.
 */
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

/**
 * The catalog's own cost spelling, projected onto the four rates the app stores. Cache prices are
 * optional upstream, and an absent one is free rather than unknown: a provider that publishes no
 * cache rate does not bill for cache separately.
 */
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
  /** Context window in tokens; absent when the catalog has no figure for it. */
  readonly context?: number
  /** Maximum output tokens; absent when the catalog has no figure for it. */
  readonly output?: number
  /** USD per million tokens; absent when the catalog publishes no pricing for the model. */
  readonly cost?: ModelCostRates
  readonly modalities?: ModelModalities
}

export type ModelCatalogProvider = {
  /** Endpoint the provider publishes, used to recognise a base URL typed into the form. */
  readonly api?: string
  /** Models keyed by the id the provider sends. */
  readonly models: Record<string, ModelCatalogEntry>
}

export type ModelCatalog = { readonly providers: Record<string, ModelCatalogProvider> }
