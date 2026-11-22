import type { Settings, SettingsPatch } from './settings-schema.js'
import { patchJsonFile, readJson, dataPath, type JsonChange } from '../storage/json-file.js'

export const settingsFile = () => dataPath('settings.json')

export const readSettings = () => readJson<Settings>(settingsFile()) ?? {}

/**
 * The read for a caller that has to keep working without its settings: `readSettings` throws on a
 * hand-edited file, which would otherwise fail a whole run over one bad file.
 */
export const readSettingsOr = (fallback: Settings = {}): Settings => {
  try {
    return readSettings()
  } catch {
    return fallback
  }
}

export const updateSettings = (patch: SettingsPatch) => {
  patchJsonFile(
    settingsFile(),
    Object.entries(patch).map(([key, value]): JsonChange => [[key], value ?? undefined]),
  )
}
