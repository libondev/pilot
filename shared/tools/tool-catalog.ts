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
