import type { WorkspaceRoot } from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import { ipcMain } from 'electron'
import { namedRootsOrHome } from '../../shared/chat/workspace-roots.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { defaultWorkspacePath } from './default-workspace.js'
import { indexedPathOf, mentionPathOf, searchWorkspaceFiles } from './file-index.js'
import { recordUsage } from './mention-usage.js'

const parseRoots = (value: unknown): WorkspaceRoot[] =>
  Array.isArray(value)
    ? value.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') {
          return []
        }

        const root = entry as { path?: unknown; name?: unknown }

        return typeof root.path === 'string' && root.path
          ? [{ path: root.path, name: typeof root.name === 'string' ? root.name : null }]
          : []
      })
    : []

/** Labels as the prompt lists them, so a mention and a path the model writes agree. */
const rootsOf = (value: unknown): NamedRoot[] =>
  namedRootsOrHome(parseRoots(value), defaultWorkspacePath())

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
  ipcMain.handle(ipcChannels.files.used, async (_event, roots: unknown, path: unknown) => {
    if (typeof path !== 'string' || !path) {
      return
    }

    const absolute = await indexedPathOf(rootsOf(roots), path)

    if (absolute) {
      recordUsage(absolute)
    }
  })
}
