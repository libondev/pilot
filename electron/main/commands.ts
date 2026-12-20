import type { WorkspaceRoot } from '../../shared/chat/chat.js'
import { ipcMain } from 'electron'
import { nameWorkspaceRoots } from '../../shared/chat/workspace-labels.js'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { parseSettingsWorkspaces } from '../../shared/settings/workspaces.js'
import { localConnectionId } from '../../shared/workspace/connections.js'
import { allCommandRows, commandRows, inspectCommandSources } from './command-discovery.js'
import { pickMarkdownSources } from './dialogs.js'

const rootLocationsOf = (value: unknown): WorkspaceRoot[] => {
  if (!Array.isArray(value)) {
    return []
  }

  return value.flatMap((entry, index) => {
    if (!isRecord(entry)) {
      return []
    }

    const path = typeof entry.path === 'string' ? entry.path.trim() : ''

    if (!path) {
      return []
    }

    const connectionId =
      typeof entry.connectionId === 'string' && entry.connectionId.trim()
        ? entry.connectionId.trim()
        : localConnectionId

    return [
      {
        id: typeof entry.id === 'string' && entry.id ? entry.id : `composer:${index}`,
        connectionId,
        path,
        name: null,
      },
    ]
  })
}

export const registerCommands = () => {
  ipcMain.handle(ipcChannels.commands.list, (_event, roots: unknown) =>
    commandRows(nameWorkspaceRoots(rootLocationsOf(roots))),
  )
  // The settings page asks for every workspace at once; the composer asks about the one it serves
  ipcMain.handle(ipcChannels.commands.all, (_event, workspaces: unknown) =>
    allCommandRows(parseSettingsWorkspaces(workspaces)),
  )
  ipcMain.handle(ipcChannels.commands.pick, () => pickMarkdownSources())
  ipcMain.handle(ipcChannels.commands.inspect, (_event, paths: unknown) =>
    inspectCommandSources(
      Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string')
        : [],
    ),
  )
}
