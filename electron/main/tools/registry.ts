import type { ToolModule } from './types.js'
import { mcpToolModules } from '../mcp/manager.js'
import { advisorModule } from './advisor.js'
import { askUserModule } from './ask-user.js'
import { browserModule } from './browser.js'
import { builtinModules } from './builtins.js'
import { codemodeModule } from './codemode.js'
import { exploreModule } from './explore.js'
import { findModule } from './find.js'
import { pilotConfigModule } from './pilot-config.js'
import { pilotUiModule } from './pilot-ui.js'
import { todoListModule } from './todo-list.js'
import { webFetchModule } from './web-fetch.js'
import { webSearchModule } from './web-search.js'

/**
 * The one list. Adding a tool is one import and one entry here — the settings page, the toggles and
 * the prompt estimate all read it, so nothing else has to learn about it.
 *
 * A function rather than an array because MCP tools arrive and leave with their servers: the caller
 * reads the current set synchronously, and a server that is still connecting contributes nothing.
 */
const builtinToolModules: readonly ToolModule[] = [
  ...builtinModules,
  findModule,
  webFetchModule,
  webSearchModule,
  browserModule,
  askUserModule,
  todoListModule,
  pilotConfigModule,
  pilotUiModule,
  codemodeModule,
  exploreModule,
  advisorModule,
]

export const toolModules = (): readonly ToolModule[] => [...builtinToolModules, ...mcpToolModules()]
