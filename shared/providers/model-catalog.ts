/**
 * The slice of the models.dev catalog the app reads: limits, prices and modalities the provider form
 * fills in. build/model-catalog.ts projects it at build time and the renderer receives this shape.
 */
/**
 * Modalities exactly as the catalog publishes them ("text", "image", "pdf"…); a new one needs no
 * change here.
 */
export type ModelModalities = {
  readonly input: readonly string[]
  readonly output: readonly string[]
}

/**
 * USD per million tokens. `imageOutput` is absent when image tokens cost the text output rate, which
 * is also how a model that never generates one is priced.
 */
export type ModelCostRates = {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly imageOutput?: number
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
        readonly image_output?: number
      }
    | undefined,
): ModelCostRates | undefined =>
  cost
    ? {
        input: cost.input ?? 0,
        output: cost.output ?? 0,
        cacheRead: cost.cache_read ?? 0,
        cacheWrite: cost.cache_write ?? 0,
        ...(cost.image_output !== undefined ? { imageOutput: cost.image_output } : {}),
      }
    : undefined

export type ModelCatalogEntry = {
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
