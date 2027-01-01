import { ipcMain } from 'electron'
import { parseWorkspaceRoots } from '../../shared/chat/workspace-file.js'
import { nameWorkspaceRoots } from '../../shared/chat/workspace-labels.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { parseSettingsWorkspaces } from '../../shared/settings/workspaces.js'
import { allCommandRows, commandRows, inspectCommandSources } from './command-discovery.js'
import { pickMarkdownSources } from './dialogs.js'

export const registerCommands = () => {
  ipcMain.handle(ipcChannels.commands.list, (_event, roots: unknown) =>
    commandRows(nameWorkspaceRoots(parseWorkspaceRoots(roots))),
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
