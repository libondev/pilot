import { isNil } from 'pxd/utils/is'
import {
  catalogOf,
  type ModelCatalog,
  type ModelCatalogEntry,
  type ModelCatalogProvider,
  type ModelCostRates,
  type ModelModalities,
} from '../../shared/providers/model-catalog.js'
import { modelLimitsOf } from '../../shared/providers/model-provider-schema.js'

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

type ModelLimitsIndex = {
  providers: ModelCatalog['providers']
  /** The catalog provider whose API lives on a host, so a typed endpoint resolves without a scan. */
  byHost: Map<string, ModelCatalogProvider>
  /** Most commonly published limits per model id, so one optimistic listing cannot set the preset. */
  byId: Map<string, ModelCatalogEntry>
  bySpelling: Map<string, ModelCatalogEntry>
  /** Most commonly published prices per model id, voted on separately from the limits. */
  costsById: Map<string, ModelCostRates>
  costsBySpelling: Map<string, ModelCostRates>
  /** Input modalities per model id (and spelling), unioned across listings: one saying image is enough. */
  inputs: Map<string, readonly string[]>
  names: Map<string, string>
}

let index: Promise<ModelLimitsIndex> | undefined

const limitsKey = (limits: ModelCatalogEntry) => `${limits.context ?? ''}|${limits.output ?? ''}`

const costKey = (cost: ModelCostRates) =>
  `${cost.input}|${cost.output}|${cost.cacheRead}|${cost.cacheWrite}`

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
  const spellings = new Map<string, Map<string, number>>()
  const published = new Map<string, ModelCatalogEntry>()
  const costPublished = new Map<string, ModelCostRates>()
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

      published.set(key, entry)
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
    }
  }

  const byId = new Map<string, ModelCatalogEntry>()

  for (const [id, counts] of votes) {
    const key = leader(counts)
    const limits = isNil(key) ? undefined : published.get(key)

    if (limits) {
      byId.set(id, limits)
    }
  }

  const bySpelling = new Map<string, ModelCatalogEntry>()

  // Only the best-attested spelling of a model is reachable this way: "claude-sonnet-4.5" resolves
  // because "claude-sonnet-4-5" is what most providers send, and a stray dot cannot shadow it.
  for (const [spelling, counts] of spellings) {
    const id = leader(counts)
    const limits = isNil(id) ? undefined : byId.get(id)

    if (limits) {
      bySpelling.set(spelling, limits)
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

  const costsBySpelling = new Map<string, ModelCostRates>()

  for (const [spelling, counts] of spellings) {
    const id = leader(counts)
    const cost = isNil(id) ? undefined : costsById.get(id)

    if (cost) {
      costsBySpelling.set(spelling, cost)
    }
  }

  return {
    providers: catalog.providers,
    byHost,
    byId,
    bySpelling,
    costsById,
    costsBySpelling,
    inputs,
    names,
  }
}

const loadIndex = async () => {
  // The projection is a few hundred kilobytes, so it loads on the first lookup instead of at startup.
  index ??= import('virtual:model-catalog').then((module) => buildIndex(catalogOf(module.default)))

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
 * The lookup both limits and prices take: the provider the form points at first, then the most
 * commonly published entry for the id, then its forgiving spelling. `pick` differs between them.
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
  resolveWith(state, id, hints, (entry) => entry, state.byId, state.bySpelling)

/** Prices resolve like limits, except that an entry with no price does not hide another listing's. */
const resolveCost = (
  state: ModelLimitsIndex,
  id: string,
  hints: ModelLimitsHints,
): ModelCostRates | undefined =>
  resolveWith(state, id, hints, (entry) => entry.cost, state.costsById, state.costsBySpelling)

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

  const published = resolve(await loadIndex(), id, hints)?.modalities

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
