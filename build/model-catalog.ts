import type { Plugin } from 'vite-plus'
import { noCatalogRef, type ModelCatalogPayload } from '../shared/providers/model-catalog.js'

/** The renderer imports this id; the plugin below is its only producer. */
const modelCatalogModule = 'virtual:model-catalog'

/** Hands out an offset per distinct value, so a figure published by 900 providers is stored once. */
const poolOf = <T>() => {
  const offsets = new Map<string, number>()
  const values: T[] = []

  return {
    values,
    ref(value: T) {
      const key = JSON.stringify(value)
      const known = offsets.get(key)

      if (known !== undefined) {
        return known
      }

      offsets.set(key, values.length)
      values.push(value)

      return values.length - 1
    },
  }
}

/**
 * models.dev writes `0` where a figure does not apply — a picture request has no window, a decision
 * model no output budget. Taken literally it reaches the form as a limit the save rejects as
 * non-positive, so it is read as the absence it means.
 */
const publishedLimit = (value: number | undefined) =>
  value !== undefined && value > 0 ? value : noCatalogRef

/**
 * Reads the catalog out of `@opencode-ai/models`, which ships it as one 7 MB module of every
 * provider, price and benchmark. Limits, price and modalities leave this function per model, and
 * each distinct value is pooled once: the same model listed by forty gateways costs one listing.
 */
const project = async (): Promise<ModelCatalogPayload> => {
  const { providers } = await import('@opencode-ai/models/snapshot')
  const names = poolOf<string>()
  const ids = poolOf<string>()
  const limits = poolOf<number[]>()
  const costs = poolOf<number[]>()
  const modalities = poolOf<string[][]>()
  const shipped: [string, string, number[]][] = []

  for (const [providerId, provider] of Object.entries(providers)) {
    const rows: number[] = []

    for (const [modelId, model] of Object.entries(provider.models)) {
      rows.push(
        ids.ref(modelId),
        model.name === undefined ? noCatalogRef : names.ref(model.name),
        limits.ref([publishedLimit(model.limit?.context), publishedLimit(model.limit?.output)]),
        model.cost
          ? costs.ref([
              model.cost.input ?? 0,
              model.cost.output ?? 0,
              model.cost.cache_read ?? 0,
              model.cost.cache_write ?? 0,
            ])
          : noCatalogRef,
        model.modalities === undefined
          ? noCatalogRef
          : modalities.ref([[...model.modalities.input], [...model.modalities.output]]),
      )
    }

    shipped.push([providerId, provider.api ?? '', rows])
  }

  return {
    n: names.values,
    i: ids.values,
    l: limits.values,
    c: costs.values,
    m: modalities.values,
    p: shipped,
  }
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
