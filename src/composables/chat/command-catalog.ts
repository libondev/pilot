import type { CommandTemplate } from '../../../shared/commands/commands.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { createScopedList } from './scoped-list.js'

/**
 * The `/` commands of the workspace on screen. Application-wide rather than per conversation: the
 * list depends on the workspace's roots, and the settings page reads the same one.
 */
const list = createScopedList<CommandTemplate>(
  (roots) => api?.commands.list([...roots]) ?? Promise.resolve([]),
)

export const chatCommands = list.rows

export const loadChatCommands = list.read
