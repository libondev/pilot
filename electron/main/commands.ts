import { ipcMain, shell } from 'electron'
import { basename } from 'node:path'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { commandRows, inspectCommandSources } from './command-discovery.js'
import { pickPaths } from './dialogs.js'

const pickCommandSources = () =>
  pickPaths({
    properties: ['openFile', 'openDirectory', 'multiSelections'],
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })

export const registerCommands = () => {
  ipcMain.handle(ipcChannels.commands.list, (_event, roots: unknown) =>
    commandRows(
      Array.isArray(roots)
        ? roots
            .filter((entry): entry is string => typeof entry === 'string' && entry !== '')
            .map((path) => ({ label: basename(path), path }))
        : [],
    ),
  )
  ipcMain.handle(ipcChannels.commands.pick, () => pickCommandSources())
  ipcMain.handle(ipcChannels.commands.inspect, (_event, paths: unknown) =>
    inspectCommandSources(
      Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string')
        : [],
    ),
  )
  ipcMain.handle(ipcChannels.commands.reveal, (_event, path: unknown) => {
    if (typeof path === 'string' && path) {
      shell.showItemInFolder(path)
    }
  })
}
