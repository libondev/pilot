/**
 * The slice of the models.dev catalog the provider form needs. The package ships the whole catalog -
 * pricing, modalities, links - and the form only asks for two numbers per model, so the projection
 * happens at build time (build/model-catalog.ts) and the renderer receives this shape.
 */
export type ModelCatalogLimits = readonly [context: number, output: number]

export type ModelCatalogProvider = {
  /** Endpoint the provider publishes, used to recognise a base URL typed into the form. */
  readonly api?: string
  /** Models keyed by the id the provider sends; a `0` means the catalog has no figure for it. */
  readonly models: Record<string, ModelCatalogLimits>
}

export type ModelCatalog = { readonly providers: Record<string, ModelCatalogProvider> }
