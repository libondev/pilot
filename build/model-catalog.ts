import type {
  ModelCatalog,
  ModelCatalogLimits,
  ModelCatalogProvider,
} from '../shared/providers/model-catalog.js'
import type { ModelDefinition } from '../shared/providers/model-provider-schema.js'
import type { Plugin } from 'vite-plus'
import { pickPresetModels, presetCatalogProviders } from '../shared/providers/preset-catalog.js'

/** The renderer imports this id; the plugin below is its only producer. */
export const modelCatalogModule = 'virtual:model-catalog'

type Projection = {
  /** What the model form looks up limits in. */
  catalog: ModelCatalog
  /** The newest models of each built-in preset, keyed by preset id. */
  presets: Record<string, ModelDefinition[]>
}

/**
 * Reads the catalog out of `@opencode-ai/models`, which ships it as one 7 MB module of every
 * provider, price and benchmark. Nothing but the two limits per model leaves this function, and the
 * preset lists are narrowed to the hand-counted few a preset starts with.
 */
const project = async (): Promise<Projection> => {
  const { providers } = await import('@opencode-ai/models/snapshot')
  const projected: Record<string, ModelCatalogProvider> = {}

  for (const [id, provider] of Object.entries(providers)) {
    const models: Record<string, ModelCatalogLimits> = {}

    for (const [modelId, model] of Object.entries(provider.models)) {
      models[modelId] = {
        ...(model.limit?.context ? { context: model.limit.context } : {}),
        ...(model.limit?.output ? { output: model.limit.output } : {}),
        // The catalog prices cache reads but not cache writes; the form falls back for the missing
        // one, and a model left without a figure simply shows no cost
        ...(model.cost
          ? {
              cost: {
                ...(model.cost.input ? { input: model.cost.input } : {}),
                ...(model.cost.output ? { output: model.cost.output } : {}),
                ...(model.cost.cache_read ? { cacheRead: model.cost.cache_read } : {}),
              },
            }
          : {}),
      }
    }

    projected[id] = { ...(provider.api ? { api: provider.api } : {}), models }
  }

  return {
    catalog: { providers: projected },
    presets: Object.fromEntries(
      Object.entries(presetCatalogProviders).map(([presetId, providerId]) => [
        presetId,
        pickPresetModels(providers[providerId]),
      ]),
    ),
  }
}

const render = ({ catalog, presets }: Projection) =>
  `export default ${JSON.stringify(catalog)}\nexport const presets = ${JSON.stringify(presets)}`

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
