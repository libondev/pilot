import type { ChatThinkingLevel } from '../chat/chat.js'
import type { ImageApi, ImageModel } from '@earendil-works/pi-ai'
import { modelThinkingMeta, type ModelThinkingMeta } from './thinking-meta.js'

const normalizedWire = (meta: ModelThinkingMeta, level: ChatThinkingLevel) =>
  meta.aliases?.[level]?.wire?.trim()

const numericWire = (wire: string | undefined) =>
  wire && /^\d+$/.test(wire) ? Number(wire) : undefined

const requestedLevelOf = (meta: ModelThinkingMeta): ChatThinkingLevel | undefined =>
  meta.defaultLevel && meta.levels.includes(meta.defaultLevel) ? meta.defaultLevel : undefined

/** Normalizes a level or an alias wire value to a Gemini-accepted stop. */
const googleLevelOf = (value: string | undefined): ChatThinkingLevel | undefined => {
  const normalized = value?.trim().toLowerCase()

  if (!normalized) {
    return undefined
  }

  if (normalized === 'off') {
    return 'off'
  }

  if (normalized === 'max') {
    return 'high'
  }

  return ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(normalized)
    ? (normalized as ChatThinkingLevel)
    : undefined
}

const googleEnumOf = (level: ChatThinkingLevel): string | undefined => {
  switch (level) {
    case 'minimal':
      return 'MINIMAL'
    case 'low':
      return 'LOW'
    case 'medium':
      return 'MEDIUM'
    case 'high':
      return 'HIGH'
    case 'xhigh':
      return 'XHIGH'
    default:
      return undefined
  }
}

/**
 * Gemini models that accept `thinkingLevel` instead of `thinkingBudget`, mirroring pi's chat
 * adapter detection: Gemini 3 Pro/Flash and newer, plus Gemma 4.
 */
const usesGoogleThinkingLevel = (modelId: string) => {
  const id = modelId.toLowerCase()
  const version = /gemini(?:-live)?-(\d+)/.exec(id)

  return (
    /gemini-3(?:\.\d+)?-(?:pro|flash)/.test(id) ||
    Number.parseInt(version?.[1] ?? '', 10) >= 4 ||
    id === 'gemini-flash-latest' ||
    id === 'gemini-flash-lite-latest' ||
    /gemma-?4/.test(id)
  )
}

const googleBudgetOf = (modelId: string, level: ChatThinkingLevel): number => {
  if (level === 'off') {
    return 0
  }

  const effective = level === 'xhigh' || level === 'max' ? 'high' : level
  const id = modelId.toLowerCase()

  if (id.includes('2.5-pro')) {
    return { minimal: 128, low: 2048, medium: 8192, high: 32768 }[effective]
  }

  if (id.includes('2.5-flash-lite')) {
    return { minimal: 512, low: 2048, medium: 8192, high: 24576 }[effective]
  }

  if (id.includes('2.5-flash')) {
    return { minimal: 128, low: 2048, medium: 8192, high: 24576 }[effective]
  }

  return -1
}

/**
 * `generationConfig.thinkingConfig` for a Gemini image request. Absent when the model declares no
 * thinking levels or no default stop, so endpoints keep their own default.
 */
export const googleImageThinkingConfig = (
  model: ImageModel<ImageApi>,
): Record<string, unknown> | undefined => {
  const meta = modelThinkingMeta(model)

  if (!meta || meta.levels.length === 0) {
    return undefined
  }

  const requested = requestedLevelOf(meta)

  // Without a declared default the endpoint keeps its own thinking behavior.
  if (!requested) {
    return undefined
  }

  const selected = googleLevelOf(requested)
  const enabled = selected && selected !== 'off' ? selected : undefined

  if (!usesGoogleThinkingLevel(model.id)) {
    if (!enabled) {
      const budget = numericWire(normalizedWire(meta, 'off'))

      return { thinkingBudget: budget ?? 0 }
    }

    const wire = normalizedWire(meta, enabled)
    const budget = numericWire(wire)
    const level = googleLevelOf(wire) ?? enabled

    return { thinkingBudget: budget ?? googleBudgetOf(model.id, level) }
  }

  if (!enabled) {
    const wire = normalizedWire(meta, 'off')
    const budget = numericWire(wire)

    if (budget !== undefined) {
      return { thinkingBudget: budget }
    }

    const mapped = googleEnumOf(googleLevelOf(wire) ?? 'off')

    return mapped ? { thinkingLevel: mapped } : { thinkingBudget: 0 }
  }

  const wire = normalizedWire(meta, enabled)
  const budget = numericWire(wire)

  if (budget !== undefined) {
    return { thinkingBudget: budget }
  }

  const mapped = googleEnumOf(googleLevelOf(wire) ?? enabled)

  return mapped ? { thinkingLevel: mapped } : { thinkingBudget: 0 }
}

/** OpenRouter's chat-level `reasoning` object for an image model carrying thinking levels. */
export const openRouterChatReasoning = (
  model: ImageModel<ImageApi>,
): { effort: string } | undefined => {
  const meta = modelThinkingMeta(model)

  if (!meta || meta.levels.length === 0) {
    return undefined
  }

  const requested = requestedLevelOf(meta)

  if (!requested) {
    return undefined
  }

  if (requested === 'off') {
    return { effort: normalizedWire(meta, 'off') || 'none' }
  }

  return { effort: normalizedWire(meta, requested) || (requested === 'max' ? 'high' : requested) }
}
