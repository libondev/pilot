import type { AgentOverride, StoredAgentOverride } from '../../../shared/agents/profile.js'
import { storedAgentOverride } from '../../../shared/agents/profile.js'
import { appSettings, setSetting } from '../use-app-settings.js'

/** Built-in agents have a read-only file, so overrides live in settings by agent id. */
export const setAgentOverride = async (id: string, override: AgentOverride | null) => {
  const next: Record<string, StoredAgentOverride> = { ...appSettings.value.agentOverrides }

  if (override) {
    next[id] = storedAgentOverride(override)
  } else {
    delete next[id]
  }

  await setSetting('agentOverrides', next)
}
