import { ipcMain, shell } from 'electron'
import { existsSync } from 'node:fs'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { pathSourceEntries } from './path-sources.js'

/** The lists whose rows may be trashed; a path from the window is checked against them, not trusted. */
const sourceKeys = [
  settingsKeys.instructions.files,
  settingsKeys.skills.files,
  settingsKeys.commands.files,
]

const isListedSource = (path: string) => {
  const target = canonicalPath(path)

  return sourceKeys.some((key) =>
    pathSourceEntries(key).some((entry) => canonicalPath(entry.path) === target),
  )
}

export const registerSourceTrash = () => {
  ipcMain.handle(ipcChannels.sources.trash, async (_event, path: unknown) => {
    if (typeof path !== 'string' || !path) {
      throw new Error('A source path is required.')
    }

    if (!isListedSource(path)) {
      throw new Error(`${path} is not a source this app may trash.`)
    }

    // A row may outlive its file: unlisting it still works, there is just nothing to move
    if (existsSync(path)) {
      await shell.trashItem(path)
    }
  })
}
