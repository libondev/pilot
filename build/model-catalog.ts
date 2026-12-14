import type { Plugin } from 'vite-plus'
import { type ModelCatalogPayload, projectCatalog } from '../shared/providers/model-catalog.js'

/** The renderer imports this id; the plugin below is its only producer. */
const modelCatalogModule = 'virtual:model-catalog'

/**
 * Reads the catalog out of `@opencode-ai/models`, which ships it as one 7 MB module of every
 * provider, price and benchmark. The app later refreshes the same catalog from the network at
 * runtime; this copy is what a machine that has never been online fills the form from.
 */
const project = async (): Promise<ModelCatalogPayload> => {
  const { providers } = await import('@opencode-ai/models/snapshot')

  return projectCatalog(providers)
}

const render = (payload: ModelCatalogPayload) => `export default ${JSON.stringify(payload)}`

/**
 * Serves that projection as a module the form looks models up in. The snapshot is read here, at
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
