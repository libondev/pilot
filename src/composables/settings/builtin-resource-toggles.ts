import type { AgentRow } from '../../../shared/agents/profile.js'
import type { SquadRow } from '../../../shared/squads/squad.js'
import { toggledOff } from '../../../shared/settings/toggles.js'
import { appSettings, setSetting } from '../use-app-settings.js'

type BuiltinResource = Pick<AgentRow | SquadRow, 'id' | 'source'>

export const isBuiltinAgentEnabled = (row: BuiltinResource) =>
  row.source !== 'builtin' || !toggledOff(appSettings.value.agentToggles, row.id)

export const isBuiltinSquadEnabled = (row: BuiltinResource) =>
  row.source !== 'builtin' || !toggledOff(appSettings.value.squadToggles, row.id)

/** Built-in entries are switched off by id; only the disabled entries are stored. */
export const setBuiltinResourceEnabled = (
  setting: 'agentToggles' | 'squadToggles' | 'commandToggles' | 'actionToggles',
  id: string,
  value: unknown,
) => {
  if (typeof value !== 'boolean') {
    return
  }

  const next = { ...appSettings.value[setting] }

  if (value) {
    delete next[id]
  } else {
    next[id] = false
  }

  void setSetting(setting, next)
}
