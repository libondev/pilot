import type { OpenDialogOptions } from 'electron'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { basename } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { commandRows, inspectCommandSources } from './command-discovery.js'

const pickCommandSources = async (): Promise<string[]> => {
  const options: OpenDialogOptions = {
    properties: ['openFile', 'openDirectory', 'multiSelections'],
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  }
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)

  // Canonical, so the list holds one spelling per source and adding the same one twice is a no-op
  return picked.canceled ? [] : picked.filePaths.map(canonicalPath)
}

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
