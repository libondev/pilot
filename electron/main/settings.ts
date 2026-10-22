import type { Settings, SettingsPatch } from '../../shared/settings/settings.js'
import { ipcMain } from 'electron'
import { isRecord } from '../../shared/core/guards.js'
import { readSettings, settingsFile, updateSettings } from '../../shared/settings/settings.js'
import { broadcastToWindows } from './broadcast.js'
import { createFileStore } from './file-store.js'

// Everything crossing IPC is treated as unknown, including a patch from our own renderer: a value
// that is not a string would be written to settings.json as `[object Object]`.
const parsePatch = (value: unknown): SettingsPatch => {
  if (!isRecord(value)) {
    throw new Error('settings:update expects an object of key/value pairs.')
  }

  const patch: SettingsPatch = {}

  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || key.length > 128) {
      throw new Error(`settings:update received an invalid key: "${key}".`)
    }

    if (entry !== null && typeof entry !== 'string') {
      throw new Error(`settings:update received a non-string value for "${key}".`)
    }

    patch[key] = entry
  }

  return patch
}

export const registerSettings = () => {
  const settings = createFileStore<Settings>(settingsFile(), readSettings, {})

  ipcMain.handle('settings:get', settings.get)
  ipcMain.handle('settings:update', (_event, patch: unknown) => {
    updateSettings(parsePatch(patch))
    // Reload eagerly instead of waiting for the watcher, which could silently miss the event; the
    // duplicate that causes is dropped by the content check
    settings.reload()
  })

  settings.subscribe((state) => broadcastToWindows('settings:changed', state))
}
