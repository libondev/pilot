import type {
  ModelCatalog,
  ModelCatalogCost,
  ModelCatalogLimits,
  ModelCatalogProvider,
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

export type ModelLimits = {
  context: number
  output: number
  cost?: ModelCatalogCost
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
  byId: Map<string, ModelCatalogLimits>
  /** The same, reachable from a spelling that differs only in case or separators. */
  bySpelling: Map<string, ModelCatalogLimits>
}

let index: Promise<ModelLimitsIndex> | undefined

/** Identity of a limits pair, for tallying the entries that publish the same figures. */
const limitsKey = (limits: ModelCatalogLimits) => `${limits.context ?? ''}|${limits.output ?? ''}`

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
  const spellings = new Map<string, Map<string, number>>()
  const published = new Map<string, ModelCatalogLimits>()

  for (const provider of Object.values(catalog.providers)) {
    for (const [id, limits] of Object.entries(provider.models)) {
      const key = limitsKey(limits)

      published.set(key, limits)
      tally(votes, id, key)
      tally(spellings, spellingOf(id), id)
    }
  }

  const byId = new Map<string, ModelCatalogLimits>()

  for (const [id, counts] of votes) {
    const key = leader(counts)
    const limits = key === undefined ? undefined : published.get(key)

    if (limits) {
      byId.set(id, limits)
    }
  }

  const bySpelling = new Map<string, ModelCatalogLimits>()

  // Only the best-attested spelling of a model is reachable this way: "claude-sonnet-4.5" resolves
  // because "claude-sonnet-4-5" is what most providers send, and a stray dot cannot shadow it.
  for (const [spelling, counts] of spellings) {
    const id = leader(counts)
    const limits = id === undefined ? undefined : byId.get(id)

    if (limits) {
      bySpelling.set(spelling, limits)
    }
  }

  return { providers: catalog.providers, byId, bySpelling }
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
    // A price, unlike a limit, has no fallback: an incomplete pair would be a made-up number
    ...(limits.cost?.input !== undefined && limits.cost.output !== undefined
      ? { cost: limits.cost }
      : {}),
  }
}
