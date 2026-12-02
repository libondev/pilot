import type { Plugin } from 'vite-plus'
import {
  modelCostRatesOf,
  type ModelCatalog,
  type ModelCatalogEntry,
  type ModelCatalogProvider,
} from '../shared/providers/model-catalog.js'

/** The renderer imports this id; the plugin below is its only producer. */
export const modelCatalogModule = 'virtual:model-catalog'

/**
 * Reads the catalog out of `@opencode-ai/models`, which ships it as one 7 MB module of every
 * provider, price and benchmark. Limits, price and modalities leave this function per model.
 */
const project = async (): Promise<ModelCatalog> => {
  const { providers } = await import('@opencode-ai/models/snapshot')
  const projected: Record<string, ModelCatalogProvider> = {}

  for (const [id, provider] of Object.entries(providers)) {
    const models: Record<string, ModelCatalogEntry> = {}

    for (const [modelId, model] of Object.entries(provider.models)) {
      models[modelId] = {
        name: model.name,
        context: model.limit?.context,
        output: model.limit?.output,
        cost: modelCostRatesOf(model.cost),
        modalities: model.modalities,
      }
    }

    projected[id] = { api: provider.api, models }
  }

  return { providers: projected }
}

const render = (catalog: ModelCatalog) => `export default ${JSON.stringify(catalog)}`

/**
 * Serves that projection as a module the form can look models up in. The snapshot is read here, at
 * build time, so the renderer neither carries nor parses it.
 */
export const modelCatalog = (): Plugin => {
  let generated: string | undefined

  return {
    name: 'pilot:model-catalog',
    resolveId: (id) => (id === modelCatalogModule ? `\0${modelCatalogModule}` : undefined),
    async load(id) {
      if (id !== `\0${modelCatalogModule}`) {
        return undefined
      }

      generated ??= render(await project())

      return generated
    },
  }
}
