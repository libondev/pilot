import type { ToolModule } from './types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import {
  createBashTool,
  createEditTool,
  createFindTool,
  createGrepTool,
  createLsTool,
  createReadTool,
  createWriteTool,
} from '@earendil-works/pi-coding-agent'

/**
 * pi's file tools, one module each so they sit in the same list and the same toggles as the custom
 * ones. Descriptions and schemas stay pi's: they are model-facing and already tuned.
 */
type BuiltinDefinition = {
  name: string
  create: (cwd: string) => AgentTool<any>
  locked?: boolean
}

const definitions: BuiltinDefinition[] = [
  // Locked: every other file tool assumes the model has read what it is about to change
  { name: 'read', create: createReadTool, locked: true },
  { name: 'bash', create: createBashTool },
  { name: 'edit', create: createEditTool },
  { name: 'write', create: createWriteTool },
  { name: 'grep', create: createGrepTool },
  { name: 'find', create: createFindTool },
  { name: 'ls', create: createLsTool },
]

// Core: pi's file tools are few and almost always useful, so lazy loading should not defer them
export const builtinModules: ToolModule[] = definitions.map((definition) => ({
  name: definition.name,
  group: 'workspace',
  locked: definition.locked === true,
  core: true,
  create: (host) => definition.create(host.cwd),
}))
