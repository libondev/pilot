import type { SettingsPatch } from '../../shared/settings/settings-schema.js'
import { updateSettings } from '../../shared/settings/settings.js'
import { reloadSettings } from './settings-store.js'

/**
 * The one path every settings write takes: the atomic file patch, then an eager store reload. The
 * reload is not left to the watcher, which can miss an event and leave a caller reading a stale
 * value for the rest of the session.
 */
export const writeSettings = (patch: SettingsPatch) => {
  updateSettings(patch)
  reloadSettings()
}
