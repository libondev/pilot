import type { FileState } from '../../shared/settings-file.js'
import { BrowserWindow, ipcMain } from 'electron'
import {
  readSettings,
  settingsFile,
  updateSettings,
  type Settings,
  type SettingsPatch,
} from '../../shared/settings.js'
import { createFileStore, type FileStore } from './file-store.js'

let store: FileStore<Settings> | undefined

const requireStore = () => {
  if (!store) {
    throw new Error('settings were used before registerSettings() ran during startup')
  }

  return store
}

// Where main-process features hook in when a settings change has to be re-applied
export const subscribeSettings = (listener: (state: FileState<Settings>) => void) =>
  requireStore().subscribe(listener)

export const registerSettings = () => {
  const settings = createFileStore(settingsFile(), readSettings, {})
  store = settings

  ipcMain.handle('settings:get', settings.get)
  ipcMain.handle('settings:update', (_event, patch: SettingsPatch) => {
    updateSettings(patch)
    // Reload eagerly instead of waiting for the watcher, which could silently miss the event; the
    // duplicate that causes is dropped by the content check
    settings.reload()
  })

  settings.subscribe((state) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send('settings:changed', state)
    }
  })
}
