import type { ToolModule } from './types.js'
import { mcpToolModules } from '../mcp/manager.js'
import { askUserModule } from './ask-user.js'
import { builtinModules } from './builtins.js'
import { todoListModule } from './todo-list.js'

/**
 * The one list. Adding a tool is one import and one entry here — the settings page, the toggles and
 * the prompt estimate all read it, so nothing else has to learn about it.
 *
 * A function rather than an array because MCP tools arrive and leave with their servers: the caller
 * reads the current set synchronously, and a server that is still connecting contributes nothing.
 */
const builtinToolModules: readonly ToolModule[] = [...builtinModules, askUserModule, todoListModule]

export const toolModules = (): readonly ToolModule[] => [...builtinToolModules, ...mcpToolModules()]
