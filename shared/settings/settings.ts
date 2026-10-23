import type { Settings, SettingsPatch } from './settings-schema.js'
import { patchJsonFile, readJson, dataPath, type JsonChange } from '../storage/json-file.js'

export type { Settings, SettingsPatch, SettingsValue } from './settings-schema.js'

export const settingsFile = () => dataPath('settings.json')

export const readSettings = () => readJson<Settings>(settingsFile()) ?? {}

export const updateSettings = (patch: SettingsPatch) => {
  patchJsonFile(
    settingsFile(),
    Object.entries(patch).map(([key, value]): JsonChange => [[key], value ?? undefined]),
  )
}
