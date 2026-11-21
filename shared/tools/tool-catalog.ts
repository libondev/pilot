/**
 * What the settings page needs to know about a tool, and nothing more: the registry that produces
 * these lives in the main process, so the renderer never imports a tool implementation.
 */

import { isRecord } from '../core/guards.js'

/** Where a tool belongs in the settings list. `app` is the tool that configures Pilot itself. */
export type ToolGroup = 'workspace' | 'web' | 'app' | 'chat' | 'mcp'

/**
 * How a tool reaches the model. `always` is declared from a conversation's first turn, `lazy` only
 * once `tool_search` looks it up, `off` never. Past roughly twenty declared schemas a model's tool
 * choice starts to slip, which is why `lazy` is the default rather than `always`.
 */
export const toolModes = ['always', 'lazy', 'off'] as const

export type ToolMode = (typeof toolModes)[number]

export const isToolMode = (value: unknown): value is ToolMode =>
  toolModes.some((mode) => mode === value)

/** What a tool with no stored mode and no module default gets. */
export const defaultToolMode: ToolMode = 'lazy'

/**
 * Tools declared up front past this many are worth a word: choosing between dozens of schemas is
 * where a model's tool choice starts to slip. A suggestion only — nothing changes by itself.
 */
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
  /**
   * What the tool uses with no override. A bulk change compares against it, so a tool left on its
   * default keeps following later versions of that default instead of freezing today's value.
   */
  defaultMode: ToolMode
  /** The app relies on the tool, so it cannot be turned off. */
  locked: boolean
  serverId?: string
  displayName?: string
  description?: string
}
