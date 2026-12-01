import type { ChatModelRef } from '../chat/chat.js'
import type { ToolMode } from '../tools/tool-catalog.js'
import { isRecord } from '../core/guards.js'
import { fnv1a } from '../core/hash.js'

// Global tool settings are the default agent's defaults: an agent may override them for the tools it
// lists, and a tool it does not list is off.

/** How a tool named by an agent reaches the model. A tool the agent does not name is off. */
export const agentToolModeValues = ['inherit', 'always', 'lazy', 'off'] as const

export type AgentToolMode = (typeof agentToolModeValues)[number]

export const isAgentToolMode = (value: unknown): value is AgentToolMode =>
  typeof value === 'string' && (agentToolModeValues as readonly string[]).includes(value)

/** `inherit` reads everything the workspace and the globals offer; `isolated` reads only the agent. */
export const agentScopes = ['inherit', 'isolated'] as const

export type AgentScope = (typeof agentScopes)[number]

export const isAgentScope = (value: unknown): value is AgentScope =>
  typeof value === 'string' && (agentScopes as readonly string[]).includes(value)

/** Character cap for an agent's body; it rides in the same `<user-instructions>` rank as the user's block. */
export const agentPromptLimit = 20000

export type AgentProfile = {
  /** The tools this agent may use, and how each reaches the model. Absent is off; an explicit off excludes a pattern. */
  tools: Record<string, AgentToolMode>
  /** `isolated` reads only the names this agent picks; `inherit` reads the catalogs. */
  skillScope: AgentScope
  skillNames: string[]
  /** `isolated` makes the body the only instruction source; context, rules, tools and skills keep their layers. */
  instructionScope: AgentScope
}

export type Agent = {
  id: string
  name: string
  description: string
  model: ChatModelRef | null
  prompt: string
  profile: AgentProfile
}

/** Decides whether the app may rewrite the file. */
export type AgentSource = 'global' | 'workspace' | 'builtin'

export type AgentRow = Agent & {
  path: string
  source: AgentSource
  /** Set for a workspace agent, so two repositories with the same file name stay apart. */
  workspace: { id: string; name: string } | null
  /** False for a builtin file. */
  writable: boolean
  /** Another file claimed this id closer to the conversation: listed but unselectable. */
  shadowedBy?: string
  /** The frontmatter could not be read; the row lists it, unselectable. */
  error?: string
}

export const emptyAgentProfile = (): AgentProfile => ({
  tools: {},
  skillScope: 'inherit',
  skillNames: [],
  instructionScope: 'inherit',
})

/** An id survives a file rename, which is what keeps a conversation pointing at its agent. */
export const agentIdPattern = /^[A-Za-z0-9_-]{1,64}$/

export const isAgentId = (value: unknown): value is string =>
  typeof value === 'string' && agentIdPattern.test(value)

const slug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)

/** File name plus a digest of its path, so two repositories both carrying `reviewer.md` stay apart. */
export const fallbackAgentId = (path: string): string => {
  const parts = path.split(/[\\/]/)
  const name = parts.pop() ?? 'agent'
  const stem = name.replace(/\.md$/i, '')
  const hash = fnv1a(path)

  return `${slug(stem) || 'agent'}-${hash.toString(16).padStart(8, '0').slice(0, 8)}`
}

/** `inherit` follows the default agent; `always` and `lazy` override it; `off` excludes. */
export const narrowToolMode = (global: ToolMode, agent: AgentToolMode | undefined): ToolMode =>
  agent === undefined || agent === 'inherit' ? global : agent

/**
 * An array lists tools on global modes; a map adds each tool's mode. An explicit `off` (or `false`,
 * which YAML may produce for an unquoted off) excludes a tool a pattern would otherwise cover.
 */
export const parseAgentTools = (value: unknown): Record<string, AgentToolMode> => {
  const tools: Record<string, AgentToolMode> = {}

  if (Array.isArray(value)) {
    for (const name of value) {
      if (typeof name === 'string' && name.trim()) {
        tools[name.trim()] = 'inherit'
      }
    }

    return tools
  }

  if (!isRecord(value)) {
    return tools
  }

  for (const [name, mode] of Object.entries(value)) {
    if (!name) {
      continue
    }

    if (mode === false) {
      tools[name] = 'off'
    } else {
      tools[name] = isAgentToolMode(mode) ? mode : 'inherit'
    }
  }

  return tools
}

export const parseAgentSkillNames = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return []
  }

  const names = new Set<string>()

  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim()) {
      names.add(entry.trim())
    }
  }

  return [...names]
}
