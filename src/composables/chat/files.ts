import type { WorkspaceRoot } from '../../../shared/chat/chat.js'
import type { MentionFile } from '../../../shared/chat/file-mention.js'
import { withApi } from '../../ipc/action.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { plain } from '../../ipc/plain.js'
import { createScopedList } from './scoped-list.js'

/** The files an `@` mention can name; the main process holds the index, not this side. */

const list = createScopedList<MentionFile, readonly WorkspaceRoot[]>(
  (roots) => api?.files.search(plain([...roots]), '') ?? Promise.resolve([]),
)

export const chatFiles = list.rows

export const loadChatFiles = list.read

export const searchChatFiles = (
  roots: readonly WorkspaceRoot[],
  query: string,
): Promise<readonly MentionFile[]> =>
  withApi(
    (client) => client.files.search(plain([...roots]), query),
    [],
    () => undefined,
  )

export const mentionChatFiles = (paths: readonly string[]): Promise<readonly string[]> =>
  paths.length
    ? withApi(
        (client) => client.files.mention([...paths]),
        [],
        (cause) => api?.log.error('files:mention failed', String(cause)),
      )
    : Promise.resolve([])

/** The native picker, for paths a person cannot type. Empty when the dialog was cancelled. */
export const pickChatFiles = (): Promise<readonly string[]> =>
  withApi(
    (client) => client.files.pickMany(),
    [],
    (cause) => api?.log.error('files:pickMany failed', String(cause)),
  )
