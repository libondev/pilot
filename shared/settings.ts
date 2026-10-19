import type { Settings, SettingsPatch } from './settings-schema.js'
import { patchJsonFile, readJson, settingsPath, type JsonChange } from './settings-file.js'

export type { Settings, SettingsPatch } from './settings-schema.js'

export const settingsFile = () => settingsPath('settings.json')

export const readSettings = () => readJson<Settings>(settingsFile()) ?? {}

export const updateSettings = (patch: SettingsPatch) => {
  patchJsonFile(
    settingsFile(),
    Object.entries(patch).map(([key, value]): JsonChange => [[key], value ?? undefined]),
  )
}
