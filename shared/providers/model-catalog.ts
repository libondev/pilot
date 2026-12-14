import type { ChatThinkingLevel } from '../chat/chat.js'
import { chatThinkingLevels } from '../chat/chat.js'
import { isRecord } from '../core/guards.js'

export type ModelModalities = {
  readonly input: readonly string[]
  readonly output: readonly string[]
}
export type ModelCostRates = {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}
export const zeroModelCost: ModelCostRates = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

export type ModelCatalogEntry = {
  readonly name?: string
  readonly context?: number
  readonly output?: number
  readonly cost?: ModelCostRates
  readonly modalities?: ModelModalities
  readonly thinkingLevels?: readonly ChatThinkingLevel[]
}
export type ModelLookupHints = { providerId?: string; baseUrl?: string }

export type ModelCatalogLookupRequest = {
  ids: readonly string[]
  hints?: ModelLookupHints
  refreshOnMiss?: boolean
}

type CompactCost = readonly [number, number, number, number]
/** `[name, context, output, cost, inputModRef, outputModRef, thinkingMask]`, trailing nulls trimmed. */
export type CompactModelTuple = readonly [
  (string | null)?,
  (number | null)?,
  (number | null)?,
  (CompactCost | null)?,
  (number | null)?,
  (number | null)?,
  (number | null)?,
]

const catalogVersion = 2

/** Pre-indexed catalog queried directly in O(1) without runtime unpacking or re-indexing. */
export type ModelCatalogPayload = {
  readonly v: typeof catalogVersion
  readonly m: readonly (readonly string[])[]
  readonly models: Readonly<Record<string, CompactModelTuple>>
  readonly hosts: Readonly<Record<string, string>>
  readonly overrides: Readonly<Record<string, Readonly<Record<string, CompactModelTuple>>>>
}

export type PublishedReasoningOption = {
  type?: string
  values?: readonly unknown[]
}

export type PublishedModel = {
  name?: string
  limit?: { context?: number; output?: number }
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number }
  modalities?: { input: readonly string[]; output: readonly string[] }
  reasoning?: boolean
  reasoning_options?: readonly PublishedReasoningOption[]
}
export type PublishedCatalog = Record<
  string,
  { api?: string; models: Record<string, PublishedModel> }
>

const firstPartyProviders = new Set([
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'xai',
  'mistral',
  'meta',
  'alibaba',
  'zhipuai',
  'moonshotai',
  'minimax',
  'xiaomi',
  'xiaomi-token-plan-cn',
])

const gatewayProviders = new Set(['openrouter', 'opencode', 'opencode-go'])

const providerBonusOf = (providerId: string) => {
  if (firstPartyProviders.has(providerId)) {
    return 16
  }
  return gatewayProviders.has(providerId) ? 8 : 0
}

const levelBit = new Map<string, number>(
  chatThinkingLevels.map((level, index) => [level, 1 << index]),
)
levelBit.set('none', levelBit.get('off')!)

const budgetMask =
  levelBit.get('minimal')! | levelBit.get('low')! | levelBit.get('medium')! | levelBit.get('high')!

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isOptNum = (v: unknown) => v == null || isNum(v)
const isTextList = (v: unknown): v is readonly string[] =>
  Array.isArray(v) && v.every((item) => typeof item === 'string')

const hostOf = (url: string | undefined): string | undefined => {
  if (!url) {
    return undefined
  }
  try {
    return new URL(url).hostname.toLowerCase() || undefined
  } catch {
    return undefined
  }
}

const spellingOf = (id: string) =>
  id
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')

const trimTuple = (tuple: (string | number | CompactCost | null)[]): CompactModelTuple => {
  while (tuple.length > 0 && tuple[tuple.length - 1] === null) {
    tuple.pop()
  }
  return tuple as unknown as CompactModelTuple
}

const sameCost = (a: CompactCost | null | undefined, b: CompactCost | null | undefined) =>
  a === b ||
  (a != null && b != null && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3])

const optRecord = (v: unknown): Record<string, unknown> | undefined | null => {
  if (v == null) {
    return undefined
  }
  return isRecord(v) ? v : null
}

/** Encodes `reasoning` + `reasoning_options` into a 7-bit mask; null means undeclared. */
const parseThinkingMask = (v: Record<string, unknown>): number | null => {
  if (v.reasoning === false) {
    return 0
  }
  if (v.reasoning !== true) {
    return null
  }
  if (!Array.isArray(v.reasoning_options)) {
    return null
  }
  if (v.reasoning_options.length === 0) {
    return 0
  }

  let hasToggle = false
  let hasBudget = false
  let effortValues: readonly unknown[] | undefined

  for (const opt of v.reasoning_options) {
    if (!isRecord(opt) || typeof opt.type !== 'string') {
      continue
    }
    if (opt.type === 'toggle') {
      hasToggle = true
    } else if (opt.type === 'budget_tokens') {
      hasBudget = true
    } else if (opt.type === 'effort' && Array.isArray(opt.values)) {
      effortValues = opt.values
    }
  }

  let mask = hasToggle ? levelBit.get('off')! : 0

  if (effortValues) {
    for (const raw of effortValues) {
      if (typeof raw !== 'string') {
        continue
      }
      const bit = levelBit.get(raw.trim().toLowerCase())
      if (bit) {
        mask |= bit
      }
    }
  } else if (hasBudget) {
    mask |= budgetMask
  } else if (hasToggle) {
    mask |= levelBit.get('high')!
  }

  return mask
}

const decodeThinkingMask = (mask: number): ChatThinkingLevel[] => {
  const levels: ChatThinkingLevel[] = []

  for (let index = 0; index < chatThinkingLevels.length; index += 1) {
    if ((mask & (1 << index)) !== 0) {
      levels.push(chatThinkingLevels[index]!)
    }
  }

  return levels
}

const parseEntry = (
  v: unknown,
  intern: (list: readonly string[]) => number,
): CompactModelTuple | undefined => {
  if (!isRecord(v) || (v.name != null && typeof v.name !== 'string')) {
    return undefined
  }
  const limit = optRecord(v.limit)
  const rawCost = optRecord(v.cost)
  if (limit === null || rawCost === null || !isOptNum(limit?.context) || !isOptNum(limit?.output)) {
    return undefined
  }
  let cost: CompactCost | null = null
  if (rawCost) {
    const { input, output, cache_read: cr, cache_write: cw } = rawCost
    if (!isOptNum(input) || !isOptNum(output) || !isOptNum(cr) || !isOptNum(cw)) {
      return undefined
    }
    cost = [
      isNum(input) ? input : 0,
      isNum(output) ? output : 0,
      isNum(cr) ? cr : 0,
      isNum(cw) ? cw : 0,
    ]
  }
  let inRef: number | null = null
  let outRef: number | null = null
  if (v.modalities != null) {
    if (
      !isRecord(v.modalities) ||
      !isTextList(v.modalities.input) ||
      !isTextList(v.modalities.output)
    ) {
      return undefined
    }
    inRef = intern(v.modalities.input)
    outRef = intern(v.modalities.output)
  }
  // models.dev publishes 0 where a limit does not apply (e.g. image models); treat as absent.
  const ctx = isNum(limit?.context) && limit.context > 0 ? limit.context : null
  const out = isNum(limit?.output) && limit.output > 0 ? limit.output : null
  const thinkingMask = parseThinkingMask(v)
  return trimTuple([
    typeof v.name === 'string' ? v.name.trim() || null : null,
    ctx,
    out,
    cost,
    inRef,
    outRef,
    thinkingMask,
  ])
}

/** Guard for disk cache payloads so stale formats from older builds are cleanly refetched. */
export const isCatalogPayload = (value: unknown): value is ModelCatalogPayload =>
  isRecord(value) &&
  value.v === catalogVersion &&
  Array.isArray(value.m) &&
  isRecord(value.models) &&
  isRecord(value.hosts) &&
  isRecord(value.overrides)

/** Compiles a published models.dev catalog into an O(1) lookup payload, skipping malformed entries. */
export const compileCatalog = (raw: unknown): ModelCatalogPayload | undefined => {
  if (!isRecord(raw)) {
    return undefined
  }
  const modalities: (readonly string[])[] = []
  const modIds = new Map<string, number>()
  const intern = (list: readonly string[]) => {
    const key = list.join('\0')
    const known = modIds.get(key)
    if (known !== undefined) {
      return known
    }
    const index = modalities.length
    modalities.push([...list])
    modIds.set(key, index)
    return index
  }

  const hosts: Record<string, string> = {}
  const models: Record<string, CompactModelTuple> = {}
  const overrides: Record<string, Record<string, CompactModelTuple>> = {}
  const scores = new Map<string, number>()
  const perProvider: [string, [string, CompactModelTuple][]][] = []
  let total = 0

  for (const [providerId, provider] of Object.entries(raw)) {
    if (!isRecord(provider) || !isRecord(provider.models)) {
      continue
    }
    const host = typeof provider.api === 'string' ? hostOf(provider.api) : undefined
    if (host && !(host in hosts)) {
      hosts[host] = providerId
    }
    const bonus = providerBonusOf(providerId)
    const entries: [string, CompactModelTuple][] = []
    for (const [modelId, model] of Object.entries(provider.models)) {
      const tuple = parseEntry(model, intern)
      if (!tuple) {
        continue
      }
      total += 1
      entries.push([modelId, tuple])
      const score =
        bonus +
        (tuple[3] ? 4 : 0) +
        (tuple[1] != null ? 2 : 0) +
        (tuple[4] != null ? 2 : 0) +
        (tuple[6] != null && tuple[6] > 0 ? 2 : 0) +
        (tuple[0] ? 1 : 0)
      if (score > (scores.get(modelId) ?? -1)) {
        scores.set(modelId, score)
        models[modelId] = tuple
      }
    }
    if (entries.length > 0) {
      perProvider.push([providerId, entries])
    }
  }
  if (total === 0) {
    return undefined
  }

  for (const [providerId, entries] of perProvider) {
    let diffMap: Record<string, CompactModelTuple> | undefined
    for (const [modelId, t] of entries) {
      const b = models[modelId]!
      const diff: (string | number | CompactCost | null)[] = [
        null,
        t[1] != null && t[1] !== b[1] ? t[1] : null,
        t[2] != null && t[2] !== b[2] ? t[2] : null,
        t[3] && !sameCost(t[3], b[3]) ? t[3] : null,
        t[4] != null && t[4] !== b[4] ? t[4] : null,
        t[5] != null && t[5] !== b[5] ? t[5] : null,
        t[6] != null && t[6] !== b[6] ? t[6] : null,
      ]
      if (diff.some((slot) => slot !== null)) {
        diffMap ??= {}
        diffMap[modelId] = trimTuple(diff)
      }
    }
    if (diffMap) {
      overrides[providerId] = diffMap
    }
  }
  return { v: catalogVersion, m: modalities, models, hosts, overrides }
}

// Built lazily on the first inexact spelling miss so exact lookups pay zero index-build cost.
const spellingCache = new WeakMap<ModelCatalogPayload, Map<string, string>>()

const spellingIndexOf = (catalog: ModelCatalogPayload) => {
  let index = spellingCache.get(catalog)
  if (!index) {
    index = new Map()
    const ids = Object.keys(catalog.models)
    for (const id of ids) {
      const key = spellingOf(id)
      if (key && !index.has(key)) {
        index.set(key, id)
      }
    }
    // Index unprefixed tails after full ids so bare lookups match entries only listed under `vendor/model`.
    for (const id of ids) {
      const cut = id.lastIndexOf('/')
      if (cut === -1) {
        continue
      }
      const key = spellingOf(id.slice(cut + 1))
      if (key && !index.has(key)) {
        index.set(key, id)
      }
    }
    spellingCache.set(catalog, index)
  }
  return index
}

const materialize = (
  catalog: ModelCatalogPayload,
  base: CompactModelTuple | undefined,
  ov: CompactModelTuple | undefined,
): ModelCatalogEntry => {
  const name = ov?.[0] ?? base?.[0] ?? undefined
  const context = ov?.[1] ?? base?.[1] ?? undefined
  const output = ov?.[2] ?? base?.[2] ?? undefined
  const cost = ov?.[3] ?? base?.[3] ?? undefined
  const inRef = ov?.[4] ?? base?.[4] ?? undefined
  const outRef = ov?.[5] ?? base?.[5] ?? undefined
  const thinkingMask = ov?.[6] ?? base?.[6] ?? undefined
  return {
    name,
    context,
    output,
    cost: cost
      ? { input: cost[0], output: cost[1], cacheRead: cost[2], cacheWrite: cost[3] }
      : undefined,
    modalities:
      inRef !== undefined && outRef !== undefined
        ? {
            input: [...(catalog.m[inRef] ?? [])],
            output: [...(catalog.m[outRef] ?? [])],
          }
        : undefined,
    thinkingLevels: thinkingMask !== undefined ? decodeThinkingMask(thinkingMask) : undefined,
  }
}

/** O(1) lookup: checks exact id (full and unprefixed) first, then punctuation-insensitive spelling. */
export const lookupCatalogEntry = (
  catalog: ModelCatalogPayload,
  id: string,
  hints: ModelLookupHints = {},
): ModelCatalogEntry | undefined => {
  const trimmed = id.trim()
  if (!trimmed) {
    return undefined
  }
  const hostProvider = hostOf(hints.baseUrl)
  let providerId: string | undefined
  if (hints.providerId && hints.providerId in catalog.overrides) {
    providerId = hints.providerId
  } else if (hostProvider) {
    providerId = catalog.hosts[hostProvider]
  }
  const providerOverrides = providerId ? catalog.overrides[providerId] : undefined
  const cut = trimmed.lastIndexOf('/')
  const prefix = providerId ?? hints.providerId?.trim()
  const candidates: string[] = []
  if (cut === -1) {
    candidates.push(trimmed)
    if (prefix) {
      candidates.push(`${prefix}/${trimmed}`)
    }
  } else {
    candidates.push(trimmed, trimmed.slice(cut + 1))
  }

  for (const candidate of candidates) {
    const base = catalog.models[candidate]
    const override = providerOverrides?.[candidate]
    if (base || override) {
      return materialize(catalog, base, override)
    }
  }
  const bySpelling = spellingIndexOf(catalog)
  for (const candidate of candidates) {
    const resolved = bySpelling.get(spellingOf(candidate))
    if (resolved) {
      return materialize(catalog, catalog.models[resolved], providerOverrides?.[resolved])
    }
  }
  return undefined
}
