import { existsSync } from 'node:fs'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { downloadsDir } from './downloads.js'
import { currentSettings } from './settings-store.js'

/**
 * The folder the built-in workspace works in. A folder that is gone falls back to the downloads
 * folder: every tool runs with this as its cwd, so a missing one would fail every call.
 */
export const defaultWorkspacePath = () => {
  const stored = currentSettings()[settingsKeys.workspace.defaultDir]
  const chosen = typeof stored === 'string' ? stored.trim() : ''

  return chosen && existsSync(chosen) ? chosen : downloadsDir()
}
