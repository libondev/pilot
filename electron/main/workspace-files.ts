import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import { ipcMain } from 'electron'
import { parseWorkspaceRoots } from '../../shared/chat/workspace-file.js'
import { namedRootsOrHome } from '../../shared/chat/workspace-roots.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { defaultWorkspacePath } from './default-workspace.js'
import { mentionPathOf, searchWorkspaceFiles } from './file-index.js'

/** Labels as the prompt lists them, so a mention and a path the model writes agree. */
const rootsOf = (value: unknown): NamedRoot[] =>
  namedRootsOrHome(parseWorkspaceRoots(value), defaultWorkspacePath())

export const registerWorkspaceFiles = () => {
  ipcMain.handle(ipcChannels.files.search, (_event, roots: unknown, query: unknown) =>
    searchWorkspaceFiles(rootsOf(roots), typeof query === 'string' ? query : ''),
  )
  ipcMain.handle(ipcChannels.files.mention, (_event, paths: unknown) => {
    const mentions = (Array.isArray(paths) ? paths : []).flatMap((path) => {
      const mention = typeof path === 'string' && path ? mentionPathOf(path) : undefined

      return mention ? [mention] : []
    })

    return [...new Set(mentions)]
  })
}
