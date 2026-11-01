import type {
  Settings,
  SettingsPatch,
  SettingsValue,
} from '../../shared/settings/settings-schema.js'
import type { FileStore } from './file-store.js'
import { ipcMain } from 'electron'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { readSettings, settingsFile, updateSettings } from '../../shared/settings/settings.js'
import { broadcastToWindows } from './broadcast.js'
import { createFileStore } from './file-store.js'

// Everything crossing IPC is treated as unknown, including a patch from our own renderer: a value
// settings.json cannot hold would be written in a form the next read cannot parse. Exported because
// the app_config tool builds its patch from model arguments, which are just as untrusted.
export const asSettingValue = (value: unknown, key: string): SettingsValue => {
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

  throw new Error(`A value for "${key}" cannot be stored in settings.json.`)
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

let store: FileStore<Settings> | undefined

/**
 * The one write path the app itself takes, for the IPC handler and for `app_config`: the file, then
 * an eager reload instead of waiting for the watcher, which could silently miss the event. The
 * duplicate that causes is dropped by the content check in the store.
 */
export const applySettingsPatch = (patch: SettingsPatch) => {
  updateSettings(patch)
  store?.reload()
}

export const registerSettings = () => {
  const settings = createFileStore<Settings>(settingsFile(), readSettings, {})

  store = settings

  ipcMain.handle(ipcChannels.settings.get, settings.get)
  ipcMain.handle(ipcChannels.settings.update, (_event, patch: unknown) =>
    applySettingsPatch(parsePatch(patch)),
  )

  settings.subscribe((state) => broadcastToWindows(ipcChannels.settings.changed, state))
}
