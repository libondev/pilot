import type { Settings } from '../../shared/settings/settings-schema.js'
import type { FileStore } from './file-store.js'
import { readSettingsOr } from '../../shared/settings/settings.js'

/**
 * The settings the main process reads at runtime: one in-memory copy, kept current by the store's
 * watcher and by every write, with a disk read only before the store exists.
 */
let store: FileStore<Settings> | undefined

export const bindSettingsStore = (next: FileStore<Settings>) => {
  store = next
}

export const reloadSettings = () => {
  store?.reload()
}

export const currentSettings = (): Settings => store?.get().value ?? readSettingsOr()
