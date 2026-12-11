import type { ChatThinkingLevel } from '../chat/chat.js'
import { chatThinkingLevels } from '../chat/chat.js'
import { isRecord } from '../core/guards.js'

/**
 * What a model listing says about thinking: the stops it accepts, and the one a `default` request
 * sends. Every gateway spells this its own way and several send nothing at all, so a shape not listed
 * here is not an error: the fields stay absent, which leaves the request as it was before.
 *
 * Kept apart from the list parser because the wire shapes here change with the gateway, not with the
 * protocol: a new one is a branch in this file and nothing else.
 */

/** Every stop a request can carry, in scale order. `default` itself names the preset, not a stop. */
const scale = chatThinkingLevels

/** The endpoints say `none` where the scale says `off`. */
const levelOf = (value: unknown): ChatThinkingLevel | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }

  const level = value.trim().toLowerCase()

  if (level === 'none') {
    return 'off'
  }

  return scale.find((known) => known === level)
}

/** A declared list, mapped onto the scale in its own order: a gateway may name them in any order. */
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

  return scale.filter((level) => found.has(level))
}

/**
 * What one gateway says. `off` in `levels` means the endpoint accepts being switched off;
 * `enabledByDefault` is false only when the endpoint says its preset is no thinking at all, which
 * outranks any level it also names.
 */
type ThinkingDeclaration = {
  levels: ChatThinkingLevel[]
  defaultLevel?: ChatThinkingLevel
  enabledByDefault: boolean
}

const openRouterDeclaration = (entry: Record<string, unknown>): ThinkingDeclaration | undefined => {
  const reasoning = isRecord(entry.reasoning) ? entry.reasoning : undefined

  if (!reasoning) {
    return undefined
  }

  return {
    levels: levelsOf(reasoning.supported_efforts),
    defaultLevel: levelOf(reasoning.default_effort),
    enabledByDefault: reasoning.default_enabled !== false,
  }
}

const capabilityDeclaration = (entry: Record<string, unknown>): ThinkingDeclaration | undefined => {
  const capabilities = isRecord(entry.capabilities) ? entry.capabilities : undefined
  const reasoning =
    capabilities && isRecord(capabilities.reasoning) ? capabilities.reasoning : undefined

  if (!reasoning) {
    return undefined
  }

  const preset = isRecord(reasoning.default) ? reasoning.default : undefined
  // `toggle` adds a way to switch thinking off; without it `off` is not a stop the model offers
  const levels = levelsOf(reasoning.effort)

  return {
    levels: reasoning.toggle === true && !levels.includes('off') ? ['off', ...levels] : levels,
    defaultLevel: preset?.type === 'effort' ? levelOf(preset.value) : undefined,
    enabledByDefault: true,
  }
}

const flatEffortDeclaration = (entry: Record<string, unknown>): ThinkingDeclaration | undefined => {
  const effort = isRecord(entry.effort) ? entry.effort : undefined

  return effort
    ? {
        levels: levelsOf(effort.supported_levels),
        defaultLevel: levelOf(effort.default_level),
        enabledByDefault: true,
      }
    : undefined
}

const readers = [openRouterDeclaration, capabilityDeclaration, flatEffortDeclaration]

const declarationOf = (entry: unknown): ThinkingDeclaration | undefined => {
  if (!isRecord(entry)) {
    return undefined
  }

  for (const read of readers) {
    const declaration = read(entry)

    if (declaration) {
      return declaration
    }
  }

  return undefined
}

/** The stops the listing declares, in scale order; empty when it declared none or was not read. */
export const thinkingLevelsOf = (entry: unknown): ChatThinkingLevel[] =>
  declarationOf(entry)?.levels ?? []

/**
 * The stop a `default` request should send, or `undefined` when the listing said nothing. A model whose
 * preset is no thinking is `undefined` as well: sending a level would turn on what it just said is off.
 */
export const defaultThinkingLevelOf = (entry: unknown): ChatThinkingLevel | undefined => {
  const declaration = declarationOf(entry)

  return declaration?.enabledByDefault ? declaration.defaultLevel : undefined
}
