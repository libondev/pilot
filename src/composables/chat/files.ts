import type { WorkspaceRoot } from '../../../shared/chat/chat.js'
import type { MentionFile } from '../../../shared/chat/file-mention.js'
import { readonly, ref } from 'vue'
import { electronApi as api } from '../../ipc/electron-api.js'

/**
 * The files an `@` mention can name. One list is prefetched per workspace for the popover to open
 * with, and every keystroke asks the main process again — it holds the index, this side only holds
 * what was shown last.
 */

const files = ref<readonly MentionFile[]>([])

export const chatFiles = readonly(files)

/** Copied field by field: roots come out of reactive state, and the IPC clone rejects proxies. */
const plainRoots = (roots: readonly WorkspaceRoot[]) =>
  roots.map((root) => ({ path: root.path, name: root.name }))

let generation = 0

export const loadChatFiles = async (roots: readonly WorkspaceRoot[]) => {
  const current = (generation += 1)

  if (!api) {
    return
  }

  try {
    const rows = await api.files.search(plainRoots(roots), '')

    if (current === generation) {
      files.value = rows
    }
  } catch {
    if (current === generation) {
      files.value = []
    }
  }
}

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

/** A mention was inserted: the main process counts it, and later searches lift the file. */
export const recordChatFileUse = (roots: readonly WorkspaceRoot[], path: string) => {
  if (!api || !path) {
    return
  }

  // The ordering is not worth interrupting the user for
  void api.files.used(plainRoots(roots), path).catch(() => undefined)
}
