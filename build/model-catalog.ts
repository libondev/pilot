import type {
  ModelCatalog,
  ModelCatalogLimits,
  ModelCatalogProvider,
} from '../shared/providers/model-catalog.js'
import type { Plugin } from 'vite-plus'

/** The renderer imports this id; the plugin below is its only producer. */
export const modelCatalogModule = 'virtual:model-catalog'

/**
 * Reads the catalog out of `@opencode-ai/models`, which ships it as one 7 MB module of every
 * provider, price and benchmark. Nothing but the two limits per model leaves this function.
 */
const project = async (): Promise<ModelCatalog> => {
  const { providers } = await import('@opencode-ai/models/snapshot')
  const projected: Record<string, ModelCatalogProvider> = {}

  for (const [id, provider] of Object.entries(providers)) {
    const models: Record<string, ModelCatalogLimits> = {}

    for (const [modelId, model] of Object.entries(provider.models)) {
      models[modelId] = [model.limit?.context ?? 0, model.limit?.output ?? 0]
    }

    projected[id] = { ...(provider.api ? { api: provider.api } : {}), models }
  }

  return { providers: projected }
}

/**
 * Serves that projection as a module the form can look models up in. The snapshot is read here, at
 * build time, so the renderer neither carries nor parses it.
 */
export const modelCatalog = (): Plugin => {
  let projected: string | undefined

  return {
    name: 'pilot:model-catalog',
    resolveId: (id) => (id === modelCatalogModule ? `\0${modelCatalogModule}` : undefined),
    async load(id) {
      if (id !== `\0${modelCatalogModule}`) {
        return undefined
      }

      projected ??= JSON.stringify(await project())

      return `export default ${projected}`
    },
  }
}
