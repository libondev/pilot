import type { WorkspaceRoot } from '../../../shared/chat/chat.js'
import type { MentionFile } from '../../../shared/chat/file-mention.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { createScopedList } from './scoped-list.js'

/**
 * The files an `@` mention can name. One list is prefetched per workspace for the popover to open
 * with, and every keystroke asks the main process again — it holds the index, this side only holds
 * what was shown last.
 */

/** Copied field by field: roots come out of reactive state, and the IPC clone rejects proxies. */
const plainRoots = (roots: readonly WorkspaceRoot[]) =>
  roots.map((root) => ({ path: root.path, name: root.name }))

const list = createScopedList<MentionFile, readonly WorkspaceRoot[]>(
  (roots) => api?.files.search(plainRoots(roots), '') ?? Promise.resolve([]),
)

export const chatFiles = list.rows

export const loadChatFiles = list.read

export const searchChatFiles = async (
  roots: readonly WorkspaceRoot[],
  query: string,
): Promise<readonly MentionFile[]> => {
  if (!api) {
    return []
  }

  try {
    return await api.files.search(plainRoots(roots), query)
  } catch {
    return []
  }
}

/** Dropped paths as absolute mention paths; anything gone is left out. */
export const mentionChatFiles = async (
  paths: readonly string[],
): Promise<readonly string[]> => {
  if (!api || !paths.length) {
    return []
  }

  try {
    return await api.files.mention([...paths])
  } catch (cause) {
    api.log.error('files:mention failed', String(cause))

    return []
  }
}

/** The native picker, for paths a person cannot type. Empty when the dialog was cancelled. */
export const pickChatFiles = async (): Promise<readonly string[]> => {
  if (!api) {
    return []
  }

  try {
    return await api.files.pickMany()
  } catch (cause) {
    api.log.error('files:pickMany failed', String(cause))

    return []
  }
}

/** A mention was inserted: the main process counts it, and later searches lift the file. */
export const recordChatFileUse = (roots: readonly WorkspaceRoot[], path: string) => {
  if (!api || !path) {
    return
  }

  // The ordering is not worth interrupting the user for
  void api.files.used(plainRoots(roots), path).catch(() => undefined)
}
