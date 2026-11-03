/**
 * The slice of the models.dev catalog the app reads: the figures the provider form fills in, and the
 * modalities a request can rely on. The package ships the whole catalog - benchmarks, links, release
 * dates - so the projection happens at build time (build/model-catalog.ts) and the renderer receives
 * this shape.
 */
/**
 * Input and output modalities exactly as the catalog publishes them ("text", "image", "pdf",
 * "video"…), so a modality appearing there needs no change on this side.
 */
export type ModelCatalogModalities = {
  readonly input: readonly string[]
  readonly output: readonly string[]
}

export type ModelCatalogEntry = {
  /** Context window in tokens; absent when the catalog has no figure for it. */
  readonly context?: number
  /** Maximum output tokens; absent when the catalog has no figure for it. */
  readonly output?: number
  readonly modalities?: ModelCatalogModalities
}

export type ModelCatalogProvider = {
  /** Endpoint the provider publishes, used to recognise a base URL typed into the form. */
  readonly api?: string
  /** Models keyed by the id the provider sends. */
  readonly models: Record<string, ModelCatalogEntry>
}

export type ModelCatalog = { readonly providers: Record<string, ModelCatalogProvider> }
