/**
 * What the settings page needs to know about a tool, and nothing more: the registry that produces
 * these lives in the main process, so the renderer never imports a tool implementation.
 */

/**
 * Enabled tools past this many are worth offering on-demand loading for: choosing between dozens of
 * schemas is where a model's tool choice starts to slip. A suggestion only — the switch stays the
 * user's, and nothing is turned on without an answer.
 */
export const lazySuggestionThreshold = 20

/** Where a tool belongs in the settings list. `app` is the tool that configures Pilot itself. */
export type ToolGroup = 'workspace' | 'web' | 'app' | 'chat' | 'mcp'

/** One row of the tool list. `enabled` is the effective state, after the user's overrides. */
export type ToolInfo = {
  /** The pi tool name, which is also the key the toggle is stored under. */
  name: string
  group: ToolGroup
  enabled: boolean
  /** The app relies on the tool, so it cannot be turned off. */
  locked: boolean
  /** Declared from the first turn even with on-demand loading on; the rest wait for `tool_search`. */
  core: boolean
  serverId?: string
  displayName?: string
  description?: string
}
