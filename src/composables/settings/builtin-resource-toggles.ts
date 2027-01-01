import type { AgentRow } from '../../../shared/agents/profile.js'
import type { SquadRow } from '../../../shared/squads/squad.js'
import { toggledOff } from '../../../shared/settings/toggles.js'
import { appSettings, setSetting } from '../use-app-settings.js'

type BuiltinResource = Pick<AgentRow | SquadRow, 'id' | 'source'>

export const isBuiltinAgentEnabled = (row: BuiltinResource) =>
  row.source !== 'builtin' || !toggledOff(appSettings.value.agentToggles, row.id)

export const isBuiltinSquadEnabled = (row: BuiltinResource) =>
  row.source !== 'builtin' || !toggledOff(appSettings.value.squadToggles, row.id)

/** Off only when the user turned it off: an absent key keeps the action available. */
export const isActionEnabled = (name: string) => !toggledOff(appSettings.value.actionToggles, name)

/** Built-ins are markdown files under `resources/builtin/commands`; only their on/off switch is code. */
export const isBuiltinEnabled = (name: string) =>
  !toggledOff(appSettings.value.commandToggles, name)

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
