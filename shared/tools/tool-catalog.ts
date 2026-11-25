/** What the settings page needs to know about a tool; the renderer never imports one. */

import { isRecord } from '../core/guards.js'

/** Where a tool belongs in the settings list. `app` is the tool that configures Pilot itself. */
export type ToolGroup = 'workspace' | 'web' | 'app' | 'chat' | 'mcp'

/**
 * How a tool reaches the model: `always` from the first turn, `lazy` once `tool_search` finds it,
 * `off` never. Past ~20 declared schemas a model's tool choice slips, hence `lazy`.
 */
export const toolModes = ['always', 'lazy', 'off'] as const

export type ToolMode = (typeof toolModes)[number]

export const isToolMode = (value: unknown): value is ToolMode =>
  toolModes.some((mode) => mode === value)

/** What a tool with no stored mode and no module default gets. */
export const defaultToolMode: ToolMode = 'lazy'

/** Declaring more than this many up front is worth a suggestion; nothing changes by itself. */
export const upFrontSuggestionThreshold = 20

/** The stored record, cleaned: one unreadable entry does not cost the others their mode. */
export const parseToolModes = (stored: unknown): Record<string, ToolMode> => {
  const modes: Record<string, ToolMode> = {}

  if (!isRecord(stored)) {
    return modes
  }

  for (const [name, value] of Object.entries(stored)) {
    if (isToolMode(value)) {
      modes[name] = value
    }
  }

  return modes
}

/** What one agent conversation froze on its first turn: the resolved modes and the agent's list. */
export type AgentToolSnapshot = {
  modes: Record<string, ToolMode>
  /** Names, or the `mcp__*` / `mcp__<server>__*` patterns an agent allowed. */
  allow: string[] | null
}

/** `mcp__*` and `mcp__<server>__*` are the only patterns; other names are exact tool names. */
export const isMcpToolPattern = (value: string) =>
  /^mcp__([A-Za-z0-9_-]+__)?\*$/.test(value)

export const toolPatternMatches = (pattern: string, name: string) =>
  pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name

/** Locked tools stay available whatever an agent allowed; without an allowlist every enabled tool is. */
export const toolAllowed = (
  module: { name: string; locked?: boolean },
  allow: readonly string[] | null | undefined,
) =>
  module.locked === true ||
  allow == null ||
  allow.some((entry) =>
    isMcpToolPattern(entry) ? toolPatternMatches(entry, module.name) : entry === module.name,
  )

/** Exact names win; otherwise the longest matching MCP pattern (`mcp__server__*` over `mcp__*`). */
export const toolModeFor = <T extends string>(
  modes: Readonly<Record<string, T>>,
  name: string,
): T | undefined => {
  const exact = modes[name]

  if (exact !== undefined) {
    return exact
  }

  const best = Object.keys(modes)
    .filter((key) => isMcpToolPattern(key) && toolPatternMatches(key, name))
    .sort((left, right) => right.length - left.length)[0]

  return best === undefined ? undefined : modes[best]
}

/** A stored snapshot, or a bare mode map from before allowlists; a bare map excludes nothing. */
export const parseAgentToolSnapshot = (value: unknown): AgentToolSnapshot | null => {
  if (!isRecord(value)) {
    return null
  }

  if (isRecord(value.modes)) {
    return {
      modes: parseToolModes(value.modes),
      allow: Array.isArray(value.allow)
        ? value.allow.filter((name): name is string => typeof name === 'string')
        : null,
    }
  }

  const modes = parseToolModes(value)

  return Object.keys(modes).length ? { modes, allow: null } : null
}

/** One row of the tool list. `mode` is the effective state, after the user's overrides. */
export type ToolInfo = {
  /** The pi tool name, which is also the key the mode is stored under. */
  name: string
  group: ToolGroup
  mode: ToolMode
  /** What the tool uses with no override; a bulk change compares against it. */
  defaultMode: ToolMode
  /** The app relies on the tool, so it cannot be turned off. */
  locked: boolean
  serverId?: string
  displayName?: string
  description?: string
}
