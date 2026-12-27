import {
  lookupCatalogEntry,
  type ModelCatalogEntry,
  type ModelCatalogPayload,
  type ModelLookupHints,
} from '../../shared/providers/model-catalog.js'
import { modelLimitsOf } from '../../shared/providers/model-provider-schema.js'
import { electronApi } from '../ipc/electron-api.js'

export type ModelLimitsHints = ModelLookupHints
export const fallbackModelLimits = modelLimitsOf({})

let testPayload: ModelCatalogPayload | undefined

export const setModelCatalogForTest = (payload: ModelCatalogPayload | undefined) => {
  testPayload = payload
}

const lookupMany = async (
  ids: readonly string[],
  hints: ModelLimitsHints = {},
  refreshOnMiss = false,
): Promise<(ModelCatalogEntry | undefined)[]> => {
  if (testPayload) {
    return ids.map((id) => lookupCatalogEntry(testPayload!, id, hints))
  }

  if (!electronApi) {
    return ids.map(() => undefined)
  }

  const entries = await electronApi.models
    .lookup({
      ids: [...ids],
      hints:
        hints.providerId || hints.baseUrl || hints.protocol
          ? { providerId: hints.providerId, baseUrl: hints.baseUrl, protocol: hints.protocol }
          : undefined,
      refreshOnMiss,
    })
    .catch(() => ids.map(() => null))

  return entries.map((entry) => entry ?? undefined)
}

/** Single lookup returning all catalog metadata (name, limits, cost, modalities) at once. */
export const lookupModelMeta = async (
  id: string,
  hints: ModelLimitsHints = {},
  options: { refreshOnMiss?: boolean } = {},
): Promise<ModelCatalogEntry | undefined> => {
  if (!id.trim()) {
    return undefined
  }

  const [entry] = await lookupMany([id], hints, options.refreshOnMiss)

  return entry
}

export const lookupModelNames = async (ids: readonly string[], hints: ModelLimitsHints = {}) => {
  const entries = await lookupMany(ids, hints)

  return ids.map((id, index) => {
    const trimmed = id.trim()
    const name = entries[index]?.name?.trim()

    return name && name !== trimmed ? name : undefined
  })
}
