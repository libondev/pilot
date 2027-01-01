import type { Settings, SettingsPatch } from '../../shared/settings/settings-schema.js'
import type { FileStore } from './file-store.js'
import { readSettingsOr, updateSettings } from '../../shared/settings/settings.js'

/**
 * The settings the main process reads at runtime: one in-memory copy, kept current by the store's
 * watcher and by every write, with a disk read only before the store exists.
 */
let store: FileStore<Settings> | undefined

export const bindSettingsStore = (next: FileStore<Settings>) => {
  store = next
}

export const currentSettings = (): Settings => store?.get().value ?? readSettingsOr()

/**
 * The one path every settings write takes: the atomic file patch, then an eager store reload. The
 * reload is not left to the watcher, which can miss an event and leave a caller reading a stale
 * value for the rest of the session.
 */
export const writeSettings = (patch: SettingsPatch) => {
  updateSettings(patch)
  store?.reload()
}
