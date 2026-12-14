import { isNil } from 'pxd/utils/is'
import {
  catalogOf,
  type ModelCatalog,
  type ModelCatalogEntry,
  type ModelCatalogProvider,
  type ModelCatalogPayload,
  type ModelCostRates,
  type ModelModalities,
} from '../../shared/providers/model-catalog.js'
import { modelLimitsOf } from '../../shared/providers/model-provider-schema.js'
import { electronApi } from '../ipc/electron-api.js'

/**
 * What the form offers when the catalog has never heard of the id: the same pair a saved model without
 * limits gets at request time.
 */
export const fallbackModelLimits: ModelLimits = modelLimitsOf({})

type ModelLimits = ReturnType<typeof modelLimitsOf>

export type ModelLimitsHints = {
  /** The provider the form starts from, when the catalog knows it by the same id. */
  providerId?: string
  /** The endpoint typed into the form; a host the catalog publishes identifies the provider. */
  baseUrl?: string
}

/**
 * What an elected listing is trusted for. Each figure is voted on and stored apart: a key built from
 * one model's limits never answers with another model's modalities or price.
 */
type PublishedLimits = Pick<ModelCatalogEntry, 'context' | 'output'>

type ModelLimitsIndex = {
  providers: ModelCatalog['providers']
  /** The catalog provider whose API lives on a host, so a typed endpoint resolves without a scan. */
  byHost: Map<string, ModelCatalogProvider>
  /** Most commonly published limits per model id, so one optimistic listing cannot set the preset. */
  byId: Map<string, PublishedLimits>
  bySpelling: Map<string, PublishedLimits>
  /** Most commonly published prices per model id, voted on separately from the limits. */
  costsById: Map<string, ModelCostRates>
  costsBySpelling: Map<string, ModelCostRates>
  /** Output modalities per model id, voted on separately again: limits do not identify a model. */
  modalitiesById: Map<string, ModelModalities>
  modalitiesBySpelling: Map<string, ModelModalities>
  /** Input modalities per model id (and spelling), unioned across listings: one saying image is enough. */
  inputs: Map<string, readonly string[]>
  names: Map<string, string>
}

let index: Promise<ModelLimitsIndex> | undefined

const limitsKey = (limits: PublishedLimits) => `${limits.context ?? ''}|${limits.output ?? ''}`

const costKey = (cost: ModelCostRates) =>
  `${cost.input}|${cost.output}|${cost.cacheRead}|${cost.cacheWrite}`

const modalitiesKey = (modalities: ModelModalities) =>
  `${modalities.input.join(',')}|${modalities.output.join(',')}`

const takesImages = (inputs: readonly string[]) => inputs.includes('image')

const tally = (tallies: Map<string, Map<string, number>>, outer: string, inner: string) => {
  const counts = tallies.get(outer) ?? new Map<string, number>()
  counts.set(inner, (counts.get(inner) ?? 0) + 1)
  tallies.set(outer, counts)
}

/** The key published by the most providers; ties keep the first, which is catalog order. */
const leader = (counts: Map<string, number>) => {
  let winner: string | undefined
  let votes = 0

  for (const [candidate, count] of counts) {
    if (count > votes) {
      winner = candidate
      votes = count
    }
  }

  return winner
}

/**
 * The same election keyed by the forgiving spelling: only the best-attested spelling of a model is
 * reachable this way, so "claude-sonnet-4.5" resolves through "claude-sonnet-4-5" while a stray dot
 * cannot shadow it.
 */
const bySpellingOf = <T>(spellings: Map<string, Map<string, number>>, byId: Map<string, T>) => {
  const bySpelling = new Map<string, T>()

  for (const [spelling, counts] of spellings) {
    const id = leader(counts)
    const value = isNil(id) ? undefined : byId.get(id)

    if (value) {
      bySpelling.set(spelling, value)
    }
  }

  return bySpelling
}

/** Separators and case do not survive a copy and paste reliably, so they are dropped before comparing. */
const spellingOf = (id: string) =>
  id
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')

const hostOf = (url: string | undefined) => {
  if (!url) {
    return undefined
  }

  try {
    return new URL(url).hostname
  } catch {
    return undefined
  }
}

const buildIndex = (catalog: ModelCatalog): ModelLimitsIndex => {
  const votes = new Map<string, Map<string, number>>()
  const costVotes = new Map<string, Map<string, number>>()
  const modalityVotes = new Map<string, Map<string, number>>()
  const spellings = new Map<string, Map<string, number>>()
  const published = new Map<string, PublishedLimits>()
  const costPublished = new Map<string, ModelCostRates>()
  const modalityPublished = new Map<string, ModelModalities>()
  const inputs = new Map<string, readonly string[]>()
  const names = new Map<string, string>()
  const byHost = new Map<string, ModelCatalogProvider>()

  for (const provider of Object.values(catalog.providers)) {
    const host = hostOf(provider.api)

    if (host && !byHost.has(host)) {
      byHost.set(host, provider)
    }
  }

  // Union rather than a vote: one listing that takes images is enough for the hint, which exists to
  // catch text-only models, not to arbitrate between providers that disagree
  const noteInputs = (key: string, modalities: readonly string[] | undefined) => {
    if (!modalities?.length) {
      return
    }

    inputs.set(key, [...new Set([...(inputs.get(key) ?? []), ...modalities])])
  }

  for (const provider of Object.values(catalog.providers)) {
    for (const [id, entry] of Object.entries(provider.models)) {
      const key = limitsKey(entry)
      const limits: PublishedLimits = { context: entry.context, output: entry.output }

      // Only the two figures are stored under the limits key: whatever else the listing said belongs to
      // that model alone and is voted on in its own book
      published.set(key, published.get(key) ?? limits)
      tally(votes, id, key)
      tally(spellings, spellingOf(id), id)
      noteInputs(id, entry.modalities?.input)
      noteInputs(spellingOf(id), entry.modalities?.input)

      const name = entry.name?.trim()

      if (name && name !== id) {
        names.set(id, names.get(id) ?? name)
      }

      if (entry.cost) {
        const cost = costKey(entry.cost)

        costPublished.set(cost, entry.cost)
        tally(costVotes, id, cost)
      }

      if (entry.modalities) {
        const modalities = modalitiesKey(entry.modalities)

        modalityPublished.set(modalities, entry.modalities)
        tally(modalityVotes, id, modalities)
      }
    }
  }

  const byId = new Map<string, PublishedLimits>()

  for (const [id, counts] of votes) {
    const key = leader(counts)
    const limits = isNil(key) ? undefined : published.get(key)

    if (limits) {
      byId.set(id, limits)
    }
  }

  const costsById = new Map<string, ModelCostRates>()

  for (const [id, counts] of costVotes) {
    const key = leader(counts)
    const cost = isNil(key) ? undefined : costPublished.get(key)

    if (cost) {
      costsById.set(id, cost)
    }
  }

  const modalitiesById = new Map<string, ModelModalities>()

  for (const [id, counts] of modalityVotes) {
    const key = leader(counts)
    const modalities = isNil(key) ? undefined : modalityPublished.get(key)

    if (modalities) {
      modalitiesById.set(id, modalities)
    }
  }

  return {
    providers: catalog.providers,
    byHost,
    byId,
    bySpelling: bySpellingOf(spellings, byId),
    costsById,
    costsBySpelling: bySpellingOf(spellings, costsById),
    modalitiesById,
    modalitiesBySpelling: bySpellingOf(spellings, modalitiesById),
    inputs,
    names,
  }
}

let testPayload: ModelCatalogPayload | undefined

/** Test-only: answer lookups from this payload instead of the copy main keeps or the one built in. */
export const setModelCatalogForTest = (payload: ModelCatalogPayload | undefined) => {
  testPayload = payload
  index = undefined
}

/**
 * Main keeps a copy of the catalog refreshed from models.dev; the table built into the app answers
 * for a machine that has never fetched one, which is also what a plain browser against the dev
 * server has to use.
 */
const catalogPayload = async (): Promise<ModelCatalogPayload> =>
  testPayload ??
  (await electronApi?.models.catalog().catch(() => null)) ??
  (await import('virtual:model-catalog')).default

// A refresh in the background replaces the listings, so the next lookup rebuilds from the new copy
electronApi?.models.onCatalogChange(() => {
  index = undefined
})

const loadIndex = async () => {
  // The projection is a few hundred kilobytes, so it loads on the first lookup instead of at startup.
  index ??= catalogPayload().then((payload) => buildIndex(catalogOf(payload)))

  return index
}

const providerOf = (state: ModelLimitsIndex, hints: ModelLimitsHints) => {
  const named = hints.providerId ? state.providers[hints.providerId] : undefined

  if (named) {
    return named
  }

  const host = hostOf(hints.baseUrl)

  return host ? state.byHost.get(host) : undefined
}

/** A provider may prefix the vendor ("anthropic/claude-sonnet-4.5"), so the bare name is worth a try. */
const candidates = (id: string) => {
  const trimmed = id.trim()
  const cut = trimmed.lastIndexOf('/')

  return cut === -1 ? [trimmed] : [trimmed, trimmed.slice(cut + 1)]
}

/**
 * The lookup limits, prices and modalities all take: the provider the form points at first, then the
 * most commonly published entry for the id, then its forgiving spelling. `pick` and the two maps
 * differ per caller, so no caller reads a figure its own vote never elected.
 */
const resolveWith = <T>(
  state: ModelLimitsIndex,
  id: string,
  hints: ModelLimitsHints,
  pick: (entry: ModelCatalogEntry) => T | undefined,
  byId: ReadonlyMap<string, T>,
  bySpelling: ReadonlyMap<string, T>,
): T | undefined => {
  const provider: ModelCatalogProvider | undefined = providerOf(state, hints)

  for (const candidate of candidates(id)) {
    const local = provider?.models[candidate]
    const own = local ? pick(local) : undefined

    if (own) {
      return own
    }

    const known = byId.get(candidate) ?? bySpelling.get(spellingOf(candidate))

    if (known) {
      return known
    }
  }

  return undefined
}

const resolve = (state: ModelLimitsIndex, id: string, hints: ModelLimitsHints) =>
  resolveWith(state, id, hints, (entry): PublishedLimits => entry, state.byId, state.bySpelling)

/** Prices resolve like limits, except that an entry with no price does not hide another listing's. */
const resolveCost = (
  state: ModelLimitsIndex,
  id: string,
  hints: ModelLimitsHints,
): ModelCostRates | undefined =>
  resolveWith(state, id, hints, (entry) => entry.cost, state.costsById, state.costsBySpelling)

/** Modalities resolve like prices: what one listing failed to publish does not hide another's. */
const resolveModalities = (
  state: ModelLimitsIndex,
  id: string,
  hints: ModelLimitsHints,
): ModelModalities | undefined =>
  resolveWith(
    state,
    id,
    hints,
    (entry) => entry.modalities,
    state.modalitiesById,
    state.modalitiesBySpelling,
  )

/**
 * Whether the catalog lists `id` as taking image input. Undefined means it has never heard of the
 * model, which is a cue to warn about nothing.
 */
export const lookupModelVision = async (
  id: string,
  hints: ModelLimitsHints = {},
): Promise<boolean | undefined> => {
  if (!id.trim()) {
    return undefined
  }

  const state = await loadIndex()
  const provider: ModelCatalogProvider | undefined = providerOf(state, hints)

  for (const candidate of candidates(id)) {
    // The provider the form points at is what the request will reach, so its own entry decides when
    // it publishes modalities at all; otherwise the union over every listing has to do
    const local = provider?.models[candidate]?.modalities?.input

    if (local?.length) {
      return takesImages(local)
    }

    const known = state.inputs.get(candidate) ?? state.inputs.get(spellingOf(candidate))

    if (known) {
      return takesImages(known)
    }
  }

  return undefined
}

/** The modalities the catalog publishes for `id`; undefined leaves the saved model without them. */
export const lookupModelModalities = async (
  id: string,
  hints: ModelLimitsHints = {},
): Promise<ModelModalities | undefined> => {
  if (!id.trim()) {
    return undefined
  }

  const published = resolveModalities(await loadIndex(), id, hints)

  return published ? { input: [...published.input], output: [...published.output] } : undefined
}

const publishedName = (
  state: ModelLimitsIndex,
  provider: ModelCatalogProvider | undefined,
  id: string,
): string | undefined => {
  for (const candidate of candidates(id)) {
    const local = provider?.models[candidate]?.name?.trim()

    if (local && local !== candidate) {
      return local
    }

    const known = state.names.get(candidate)

    if (known) {
      return known
    }
  }

  return undefined
}

export const lookupModelNames = async (
  ids: readonly string[],
  hints: ModelLimitsHints = {},
): Promise<(string | undefined)[]> => {
  const state = await loadIndex()
  const provider = providerOf(state, hints)

  return ids.map((id) => (id.trim() ? publishedName(state, provider, id) : undefined))
}

/** The prices the catalog publishes for `id`; undefined is the caller's cue to fall back to zero. */
export const lookupModelCost = async (
  id: string,
  hints: ModelLimitsHints = {},
): Promise<ModelCostRates | undefined> => {
  if (!id.trim()) {
    return undefined
  }

  return resolveCost(await loadIndex(), id, hints)
}

/** The limits the catalog publishes for `id`; undefined is the caller's cue to fall back. */
export const lookupModelLimits = async (
  id: string,
  hints: ModelLimitsHints = {},
): Promise<ModelLimits | undefined> => {
  if (!id.trim()) {
    return undefined
  }

  const limits = resolve(await loadIndex(), id, hints)

  if (!limits) {
    return undefined
  }

  // A missing figure is a gap in the catalog rather than a limit, so it falls back
  return modelLimitsOf({ contextWindow: limits.context, maxTokens: limits.output })
}
