import type { CommandTemplate } from '../../../shared/commands/commands.js'
import { readonly, ref } from 'vue'
import { electronApi as api } from '../../ipc/electron-api.js'

/**
 * The `/` commands of the workspace on screen. Application-wide rather than per conversation: the
 * list depends on the workspace's roots, and the settings page reads the same one.
 */

const templates = ref<readonly CommandTemplate[]>([])

export const chatCommands = readonly(templates)

// Opening a conversation is asynchronous, so a read for a workspace the user has left may land late
let generation = 0

export const loadChatCommands = async (roots: readonly string[]) => {
  const current = (generation += 1)

  if (!api) {
    return
  }

  try {
    const rows = await api.commands.list([...roots])

    if (current === generation) {
      templates.value = rows
    }
  } catch {
    if (current === generation) {
      templates.value = []
    }
  }
}
