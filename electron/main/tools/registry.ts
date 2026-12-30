import type { ToolModule } from './types.js'
import { mcpToolModules } from '../mcp/manager.js'
import { advisorModule } from './advisor.js'
import { askUserModule } from './ask-user.js'
import { backgroundModule } from './background.js'
import { browserModule } from './browser.js'
import { builtinModules } from './builtins.js'
import { codemodeModule } from './codemode.js'
import { decisionModule } from './decision.js'
import { delegateModule } from './delegate.js'
import { findModule } from './find.js'
import { generateImageModule } from './generate-image.js'
import { pilotConfigModule } from './pilot-config.js'
import { pilotUiModule } from './pilot-ui.js'
import { readSessionModule } from './read-session.js'
import { sharedBoardModule } from './shared-board.js'
import { sharedNoteModule } from './shared-note.js'
import { sharedTaskModule } from './shared-task.js'
import { subagentModule } from './subagent.js'
import { todoListModule } from './todo-list.js'
import { webFetchModule } from './web-fetch.js'
import { webSearchModule } from './web-search.js'

/**
 * The one list: the settings page, the toggles and the prompt estimate all read it. MCP tools are
 * read per call because they arrive and leave with their servers, and a server that is still
 * connecting contributes nothing.
 */
const builtinToolModules: readonly ToolModule[] = [
  backgroundModule,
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
  delegateModule,
  subagentModule,
  sharedNoteModule,
  sharedTaskModule,
  sharedBoardModule,
  advisorModule,
  readSessionModule,
  generateImageModule,
  decisionModule,
]

export const toolModules = (): readonly ToolModule[] => [...builtinToolModules, ...mcpToolModules()]
