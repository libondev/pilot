import {
  zeroModelCost,
  type ModelCatalog,
  type ModelCatalogEntry,
  type ModelCatalogProvider,
  type ModelCostRates,
  type ModelModalities,
} from '../../shared/providers/model-catalog.js'
import {
  defaultModelContextWindow,
  defaultModelMaxTokens,
} from '../../shared/providers/model-provider-schema.js'

/**
 * What the form offers when the catalog has never heard of the id the user typed. Deliberately the
 * same pair a saved model without limits gets at request time, so prefilling a field never changes
 * what leaving it empty would have done.
 */
export const fallbackModelLimits: ModelLimits = {
  context: defaultModelContextWindow,
  output: defaultModelMaxTokens,
}

/** What an unknown model costs: nothing, which is also what the runtime reads into a missing cost. */
export const fallbackModelCost: ModelCostRates = zeroModelCost

export type ModelLimits = {
  context: number
  output: number
}

export type ModelLimitsHints = {
  /** The provider the form starts from, when the catalog knows it by the same id. */
  providerId?: string
  /** The endpoint typed into the form; a host the catalog publishes identifies the provider. */
  baseUrl?: string
}

type ModelLimitsIndex = {
  providers: ModelCatalog['providers']
  /** Most commonly published limits per model id, so one optimistic listing cannot set the preset. */
  byId: Map<string, ModelCatalogEntry>
  /** The same, reachable from a spelling that differs only in case or separators. */
  bySpelling: Map<string, ModelCatalogEntry>
  /** Most commonly published prices per model id, voted on separately from the limits. */
  costsById: Map<string, ModelCostRates>
  /** The same, reachable from the same forgiving spellings as the limits. */
  costsBySpelling: Map<string, ModelCostRates>
  /** Input modalities per model id (and spelling), unioned across listings: one saying image is enough. */
  inputs: Map<string, readonly string[]>
}

let index: Promise<ModelLimitsIndex> | undefined

/** Identity of a limits pair, for tallying the entries that publish the same figures. */
const limitsKey = (limits: ModelCatalogEntry) => `${limits.context ?? ''}|${limits.output ?? ''}`

/** The same idea for prices: listings that agree on all four rates vote together. */
const costKey = (cost: ModelCostRates) =>
  `${cost.input}|${cost.output}|${cost.cacheRead}|${cost.cacheWrite}`

/** The catalog answers with its own words, so a modality it starts publishing needs no change here. */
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

const buildIndex = (catalog: ModelCatalog): ModelLimitsIndex => {
  const votes = new Map<string, Map<string, number>>()
  const costVotes = new Map<string, Map<string, number>>()
  const spellings = new Map<string, Map<string, number>>()
  const published = new Map<string, ModelCatalogEntry>()
  const costPublished = new Map<string, ModelCostRates>()
  const inputs = new Map<string, readonly string[]>()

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
    const limits = key === undefined ? undefined : published.get(key)

    if (limits) {
      byId.set(id, limits)
    }
  }

  const bySpelling = new Map<string, ModelCatalogEntry>()

  // Only the best-attested spelling of a model is reachable this way: "claude-sonnet-4.5" resolves
  // because "claude-sonnet-4-5" is what most providers send, and a stray dot cannot shadow it.
  for (const [spelling, counts] of spellings) {
    const id = leader(counts)
    const limits = id === undefined ? undefined : byId.get(id)

    if (limits) {
      bySpelling.set(spelling, limits)
    }
  }

  const costsById = new Map<string, ModelCostRates>()

  for (const [id, counts] of costVotes) {
    const key = leader(counts)
    const cost = key === undefined ? undefined : costPublished.get(key)

    if (cost) {
      costsById.set(id, cost)
    }
  }

  const costsBySpelling = new Map<string, ModelCostRates>()

  for (const [spelling, counts] of spellings) {
    const id = leader(counts)
    const cost = id === undefined ? undefined : costsById.get(id)

    if (cost) {
      costsBySpelling.set(spelling, cost)
    }
  }

  return { providers: catalog.providers, byId, bySpelling, costsById, costsBySpelling, inputs }
}

const loadIndex = async () => {
  // The projection is a few hundred kilobytes, so it loads on the first lookup instead of at startup.
  index ??= import('virtual:model-catalog').then((module) => buildIndex(module.default))

  return index
}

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

const providerOf = (state: ModelLimitsIndex, hints: ModelLimitsHints) => {
  const named = hints.providerId ? state.providers[hints.providerId] : undefined

  if (named) {
    return named
  }

  const host = hostOf(hints.baseUrl)

  if (!host) {
    return undefined
  }

  const match = Object.values(state.providers).find((provider) => hostOf(provider.api) === host)

  return match
}

/** A provider may prefix the vendor ("anthropic/claude-sonnet-4.5"), so the bare name is worth a try. */
const candidates = (id: string) => {
  const trimmed = id.trim()
  const cut = trimmed.lastIndexOf('/')

  return cut === -1 ? [trimmed] : [trimmed, trimmed.slice(cut + 1)]
}

const resolve = (state: ModelLimitsIndex, id: string, hints: ModelLimitsHints) => {
  const provider: ModelCatalogProvider | undefined = providerOf(state, hints)

  for (const candidate of candidates(id)) {
    const local = provider?.models[candidate]

    if (local) {
      return local
    }

    const known = state.byId.get(candidate) ?? state.bySpelling.get(spellingOf(candidate))

    if (known) {
      return known
    }
  }

  return undefined
}

/**
 * Prices resolve like limits, with one difference: a provider-specific entry that publishes no
 * price does not hide a price another listing of the same model carries.
 */
const resolveCost = (
  state: ModelLimitsIndex,
  id: string,
  hints: ModelLimitsHints,
): ModelCostRates | undefined => {
  const provider: ModelCatalogProvider | undefined = providerOf(state, hints)

  for (const candidate of candidates(id)) {
    const local = provider?.models[candidate]?.cost

    if (local) {
      return local
    }

    const known = state.costsById.get(candidate) ?? state.costsBySpelling.get(spellingOf(candidate))

    if (known) {
      return known
    }
  }

  return undefined
}

/**
 * Whether the catalog lists `id` as taking image input, resolved the way the limits are. Undefined
 * means the catalog has never heard of the model, which is a cue to warn about nothing.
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

/**
 * The modalities the catalog publishes for `id`, resolved the way the limits are. Undefined means
 * the model is unknown, which leaves the saved model without a modality object.
 */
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

/**
 * The prices the catalog publishes for `id`, resolved the way the limits are. Undefined means the
 * catalog publishes none, which is the caller's cue to fall back to zero.
 */
export const lookupModelCost = async (
  id: string,
  hints: ModelLimitsHints = {},
): Promise<ModelCostRates | undefined> => {
  if (!id.trim()) {
    return undefined
  }

  return resolveCost(await loadIndex(), id, hints)
}

/**
 * The limits the catalog publishes for `id`, read from the provider the form points at when the
 * catalog knows it. Undefined means the model is unknown, which is the caller's cue to fall back.
 */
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
  return {
    context: limits.context ?? fallbackModelLimits.context,
    output: limits.output ?? fallbackModelLimits.output,
  }
}
