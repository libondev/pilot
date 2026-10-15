import { patchJsonFile, readJson, settingsPath, type JsonChange } from './settings-file.js'

export type Settings = Record<string, string>

// Patches, never whole documents: a full write would clobber a concurrent change. null deletes a key.
export type SettingsPatch = Record<string, string | null>

export const settingsFile = () => settingsPath('settings.json')

export const readSettings = () => readJson<Settings>(settingsFile()) ?? {}

export const updateSettings = (patch: SettingsPatch) => {
  patchJsonFile(
    settingsFile(),
    Object.entries(patch).map(([key, value]): JsonChange => [[key], value ?? undefined]),
  )
}
