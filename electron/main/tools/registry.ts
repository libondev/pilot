import type { ToolModule } from './types.js'
import { askUserModule } from './ask-user.js'
import { builtinModules } from './builtins.js'
import { todoListModule } from './todo-list.js'

/**
 * The one list. Adding a tool is one import and one entry here — the settings page, the toggles and
 * the prompt estimate all read this array, so nothing else has to learn about it.
 */
export const toolModules: readonly ToolModule[] = [...builtinModules, askUserModule, todoListModule]
