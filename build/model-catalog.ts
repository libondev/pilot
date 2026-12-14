import type { Plugin } from 'vite-plus'
import { compileCatalog } from '../shared/providers/model-catalog.js'

const modelCatalogModule = 'virtual:model-catalog'

/**
 * Compiles `@opencode-ai/models` into a pre-indexed lookup module at build time so the renderer
 * loads ready-to-query data with zero unpacking or re-indexing.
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

      if (!generated) {
        const { providers } = await import('@opencode-ai/models/snapshot')
        const compiled = compileCatalog(providers)

        if (!compiled) {
          throw new Error('failed to compile @opencode-ai/models snapshot')
        }

        // JSON.parse of a single string literal parses faster in V8 than a large JS object literal.
        generated = `export default JSON.parse(${JSON.stringify(JSON.stringify(compiled))})`
      }

      return generated
    },
  }
}
