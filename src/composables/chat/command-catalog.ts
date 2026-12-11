import type { CommandTemplate } from '../../../shared/commands/commands.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { createScopedList } from './scoped-list.js'

/** The `/` commands of the workspace on screen, shared with the settings page. */
export const useChatCommands = () =>
  createScopedList<CommandTemplate>(
    (roots) => api?.commands.list([...roots]) ?? Promise.resolve([]),
  )
