import type { AgentOverride, StoredAgentOverride } from '../../../shared/agents/profile.js'
import { storedAgentOverride } from '../../../shared/agents/profile.js'
import { appSettings, setSetting } from '../use-app-settings.js'

/** Built-in agents have a read-only file, so overrides live in settings by agent id. */
export const setAgentOverride = async (id: string, override: AgentOverride | null) => {
  const next: Record<string, StoredAgentOverride> = {}

  for (const [key, entry] of Object.entries(appSettings.value.agentOverrides)) {
    const profile = entry.profile

    next[key] = {
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      ...(entry.model !== undefined ? { model: entry.model } : {}),
      ...(entry.effort !== undefined ? { effort: entry.effort } : {}),
      ...(entry.prompt !== undefined ? { prompt: entry.prompt } : {}),
      ...(profile
        ? {
            profile: {
              ...(profile.tools ? { tools: { ...profile.tools } } : {}),
              ...(profile.skillScope ? { skillScope: profile.skillScope } : {}),
              ...(profile.skillNames ? { skillNames: [...profile.skillNames] } : {}),
              ...(profile.instructionScope ? { instructionScope: profile.instructionScope } : {}),
            },
          }
        : {}),
    }
  }

  if (override) {
    next[id] = storedAgentOverride(override)
  } else {
    delete next[id]
  }

  await setSetting('agentOverrides', next)
}
