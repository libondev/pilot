import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import { existsSync } from 'node:fs'
import { listChatContainers } from '../../shared/chat/chat-store.js'
import { namedRootsOrHome } from '../../shared/chat/workspace-roots.js'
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

/**
 * The folders a conversation runs in: its container's roots (a `.code-workspace` contributes every
 * folder it lists), or the default workspace.
 */
export const workspaceRootsOf = (containerId: string | undefined): NamedRoot[] =>
  namedRootsOrHome(
    listChatContainers().find((entry) => entry.id === containerId)?.roots ?? [],
    defaultWorkspacePath(),
  )
