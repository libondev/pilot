import type { ChatModelRef } from '../chat/chat.js'
import type { ToolMode } from '../tools/tool-catalog.js'
import { isRecord } from '../core/guards.js'
import { fnv1a } from '../core/hash.js'

// An agent only narrows the global configuration: a tool the user turned off stays off inside it,
// which is what stops a repository file from granting a capability the user never allowed.

/**
 * `inherit` is the reason this is not `ToolMode`: "said nothing" and "turned off" have to stay
 * different, or an agent overriding one tool would silently turn off every other one.
 */
export const agentToolModeValues = ['inherit', 'always', 'lazy', 'off'] as const

export type AgentToolMode = (typeof agentToolModeValues)[number]

export const isAgentToolMode = (value: unknown): value is AgentToolMode =>
  typeof value === 'string' && (agentToolModeValues as readonly string[]).includes(value)

/** `inherit` reads everything the workspace and the globals offer. */
export const agentScopes = ['inherit', 'only'] as const

export type AgentScope = (typeof agentScopes)[number]

export const isAgentScope = (value: unknown): value is AgentScope =>
  typeof value === 'string' && (agentScopes as readonly string[]).includes(value)

/** Character cap for an agent's body; it rides in the same `<user-instructions>` rank as the user's block. */
export const agentPromptLimit = 20000

export type AgentProfile = {
  /** Per-tool override. A name absent here follows the global toggle. */
  tools: Record<string, AgentToolMode>
  skillScope: AgentScope
  skillNames: string[]
  /** `only` sends the body alone, which makes an agent portable between folders with different rules. */
  instructionScope: AgentScope
}

export type Agent = {
  id: string
  name: string
  /** The one line the picker shows. */
  description: string
  /** Applied when the agent is selected, then the user's own pick wins. Null leaves it alone. */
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

/** The override never widens: a tool turned off globally is off in every agent. */
export const narrowToolMode = (global: ToolMode, agent: AgentToolMode | undefined): ToolMode => {
  if (global === 'off') {
    return 'off'
  }

  return agent === undefined || agent === 'inherit' ? global : agent
}

/** One unreadable entry does not cost the others their mode. */
export const parseAgentTools = (value: unknown): Record<string, AgentToolMode> => {
  const tools: Record<string, AgentToolMode> = {}

  if (!isRecord(value)) {
    return tools
  }

  for (const [name, mode] of Object.entries(value)) {
    if (name && isAgentToolMode(mode)) {
      tools[name] = mode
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
