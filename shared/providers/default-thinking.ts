import type { ChatThinkingLevel } from '../chat/chat.js'
import { chatThinkingLevels } from '../chat/chat.js'
import { isRecord } from '../core/guards.js'

const levelOf = (value: unknown): ChatThinkingLevel | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const level = value.trim().toLowerCase()
  return level === 'none' ? 'off' : chatThinkingLevels.find((known) => known === level)
}

const levelsOf = (value: unknown): ChatThinkingLevel[] => {
  if (!Array.isArray(value)) {
    return []
  }
  const found = new Set<ChatThinkingLevel>()
  for (const entry of value) {
    const level = levelOf(entry)
    if (level) {
      found.add(level)
    }
  }
  return chatThinkingLevels.filter((level) => found.has(level))
}

export type ThinkingDeclaration = { levels: ChatThinkingLevel[]; defaultLevel?: ChatThinkingLevel }

/** Reads gateway-declared thinking stops and default level in one pass. */
export const thinkingDeclarationOf = (entry: unknown): ThinkingDeclaration | undefined => {
  if (!isRecord(entry)) {
    return undefined
  }
  if (isRecord(entry.reasoning)) {
    const r = entry.reasoning
    return {
      levels: levelsOf(r.supported_efforts),
      defaultLevel: r.default_enabled === false ? undefined : levelOf(r.default_effort),
    }
  }
  const cap =
    isRecord(entry.capabilities) && isRecord(entry.capabilities.reasoning)
      ? entry.capabilities.reasoning
      : undefined
  if (cap) {
    const levels = levelsOf(cap.effort)
    const preset = isRecord(cap.default) ? cap.default : undefined
    return {
      levels: cap.toggle === true && !levels.includes('off') ? ['off', ...levels] : levels,
      defaultLevel: preset?.type === 'effort' ? levelOf(preset.value) : undefined,
    }
  }
  if (isRecord(entry.effort)) {
    return {
      levels: levelsOf(entry.effort.supported_levels),
      defaultLevel: levelOf(entry.effort.default_level),
    }
  }
  return undefined
}

export const thinkingLevelsOf = (entry: unknown) => thinkingDeclarationOf(entry)?.levels ?? []
export const defaultThinkingLevelOf = (entry: unknown) => thinkingDeclarationOf(entry)?.defaultLevel
