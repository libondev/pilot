import type { SquadOverride, StoredSquadOverride } from '../../../shared/squads/squad.js'
import { storedSquadOverride } from '../../../shared/squads/squad.js'
import { appSettings, setSetting } from '../use-app-settings.js'

/** Built-in squads have a read-only file, so model overrides live in settings by squad id. */
export const setSquadOverride = async (id: string, override: SquadOverride | null) => {
  const next: Record<string, StoredSquadOverride> = { ...appSettings.value.squadOverrides }

  if (override) {
    next[id] = storedSquadOverride(override)
  } else {
    delete next[id]
  }

  await setSetting('squadOverrides', next)
}
