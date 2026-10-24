import type { Settings, SettingsPatch, SettingsValue } from '../../shared/settings/settings.js'
import { ipcMain } from 'electron'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { readSettings, settingsFile, updateSettings } from '../../shared/settings/settings.js'
import { broadcastToWindows } from './broadcast.js'
import { createFileStore } from './file-store.js'

// Everything crossing IPC is treated as unknown, including a patch from our own renderer: a value
// settings.json cannot hold would be written in a form the next read cannot parse.
const asSettingValue = (value: unknown, key: string): SettingsValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }

  if (Array.isArray(value)) {
    return value.map((entry) => asSettingValue(entry, key))
  }

  if (isRecord(value)) {
    // Rebuilt here, so no prototype from the renderer survives into the file
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, asSettingValue(entry, key)]),
    )
  }

  throw new Error(`settings:update received a value for "${key}" that settings.json cannot hold.`)
}

const parsePatch = (value: unknown): SettingsPatch => {
  if (!isRecord(value)) {
    throw new Error('settings:update expects an object of key/value pairs.')
  }

  const patch: SettingsPatch = {}

  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || key.length > 128) {
      throw new Error(`settings:update received an invalid key: "${key}".`)
    }

    patch[key] = asSettingValue(entry, key)
  }

  return patch
}

export const registerSettings = () => {
  const settings = createFileStore<Settings>(settingsFile(), readSettings, {})

  ipcMain.handle(ipcChannels.settings.get, settings.get)
  ipcMain.handle(ipcChannels.settings.update, (_event, patch: unknown) => {
    updateSettings(parsePatch(patch))
    // Reload eagerly instead of waiting for the watcher, which could silently miss the event; the
    // duplicate that causes is dropped by the content check
    settings.reload()
  })

  settings.subscribe((state) => broadcastToWindows(ipcChannels.settings.changed, state))
}
