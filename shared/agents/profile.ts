import type { ChatEffortLevel, ChatModelRef } from '../chat/chat.js'
import type { ToolMode } from '../tools/tool-catalog.js'
import { isChatEffortLevel, isEntityId, modelValueOf, parseModelValue } from '../chat/chat.js'
import { fallbackEntityId } from '../core/file-name.js'
import { isRecord } from '../core/guards.js'

// Global tool settings are the default agent's defaults: an agent may override them for the tools it
// lists, and a tool it does not list is off.

/** How a tool named by an agent reaches the model. A tool the agent does not name is off. */
export const agentToolModeValues = ['inherit', 'always', 'lazy', 'off'] as const

export type AgentToolMode = (typeof agentToolModeValues)[number]

const isAgentToolMode = (value: unknown): value is AgentToolMode =>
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
  effort: ChatEffortLevel | null
  prompt: string
  profile: AgentProfile
}

/** Everything an agent defines besides its id and name; a built-in's settings override covers these. */
export type AgentDefinition = Omit<Agent, 'id' | 'name'>

/** A partial settings override for a built-in agent; an absent field keeps the built-in's own value. */
export type AgentOverride = {
  description?: string
  /** `null` clears a built-in model explicitly; absent keeps it. */
  model?: ChatModelRef | null
  /** `null` clears a built-in effort explicitly; absent keeps it. */
  effort?: ChatEffortLevel | null
  prompt?: string
  profile?: Partial<AgentProfile>
}

/** How the settings file stores a built-in agent override. */
export type StoredAgentOverride = {
  description?: string
  /** Empty string clears a built-in model; absent keeps it. */
  model?: string
  /** Empty string clears a built-in effort; absent keeps it. */
  effort?: ChatEffortLevel | ''
  prompt?: string
  profile?: Partial<AgentProfile>
}

/** Decides whether the app may rewrite the file. */
type AgentSource = 'global' | 'workspace' | 'builtin'

export type AgentRow = Agent & {
  path: string
  source: AgentSource
  /** Set for a workspace agent, so two repositories with the same file name stay apart. */
  workspace: { id: string; name: string } | null
  /** False for a builtin file. */
  writable: boolean
  /** False when the file lives on a remote host the local file manager cannot open. */
  canReveal?: boolean
  /** Another file claimed this id closer to the conversation: listed but unselectable. */
  shadowedBy?: string
  /** The frontmatter could not be read; the row lists it, unselectable. */
  error?: string
  /** The built-in file's own definition, present only while a settings override replaces part of it. */
  overridden?: AgentDefinition
}

export const emptyAgentProfile = (): AgentProfile => ({
  tools: {},
  skillScope: 'inherit',
  skillNames: [],
  instructionScope: 'inherit',
})

/** An id survives a file rename, which is what keeps a conversation pointing at its agent. */
export const isAgentId = isEntityId

/** File name plus a digest of its path, so two repositories both carrying `reviewer.md` stay apart. */
export const fallbackAgentId = (path: string): string => fallbackEntityId(path, 'agent')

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

const isOverrideText = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.length <= limit

export const isOverrideModel = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 200 && (!value || parseModelValue(value) !== null)

export const isOverrideEffort = (value: unknown): value is ChatEffortLevel | '' =>
  value === '' || isChatEffortLevel(value)

const parseStoredProfile = (value: unknown): Partial<AgentProfile> | null => {
  if (!isRecord(value)) {
    return null
  }

  const profile: Partial<AgentProfile> = {}

  if ('tools' in value) {
    profile.tools = parseAgentTools(value.tools)
  }

  if (isAgentScope(value.skillScope)) {
    profile.skillScope = value.skillScope
  }

  if ('skillNames' in value) {
    profile.skillNames = parseAgentSkillNames(value.skillNames)
  }

  if (isAgentScope(value.instructionScope)) {
    profile.instructionScope = value.instructionScope
  }

  return Object.keys(profile).length ? profile : null
}

const parseStoredOverride = (value: unknown): StoredAgentOverride | null => {
  if (!isRecord(value)) {
    return null
  }

  const override: StoredAgentOverride = {}

  if (isOverrideText(value.description, 500)) {
    override.description = value.description
  }

  if (isOverrideModel(value.model)) {
    override.model = value.model
  }

  if (isOverrideEffort(value.effort)) {
    override.effort = value.effort
  }

  if (isOverrideText(value.prompt, agentPromptLimit)) {
    override.prompt = value.prompt
  }

  const profile = parseStoredProfile(value.profile)

  if (profile) {
    override.profile = profile
  }

  return Object.keys(override).length ? override : null
}

/** Drops unreadable fields and entries, so one hand edit cannot take the whole map down. */
export const parseStoredAgentOverrides = (value: unknown): Record<string, StoredAgentOverride> => {
  if (!isRecord(value)) {
    return {}
  }

  const overrides: Record<string, StoredAgentOverride> = {}

  for (const [id, entry] of Object.entries(value)) {
    const override = isAgentId(id) ? parseStoredOverride(entry) : null

    if (override) {
      overrides[id] = override
    }
  }

  return overrides
}

export const storedAgentOverride = (override: AgentOverride): StoredAgentOverride => {
  const stored: StoredAgentOverride = {}

  if (override.description !== undefined) {
    stored.description = override.description
  }

  if (override.model !== undefined) {
    stored.model = modelValueOf(override.model)
  }

  if (override.effort !== undefined) {
    stored.effort = override.effort ?? ''
  }

  if (override.prompt !== undefined) {
    stored.prompt = override.prompt
  }

  if (override.profile) {
    const profile: Partial<AgentProfile> = {}

    if (override.profile.tools !== undefined) {
      profile.tools = override.profile.tools
    }

    if (override.profile.skillScope !== undefined) {
      profile.skillScope = override.profile.skillScope
    }

    if (override.profile.skillNames !== undefined) {
      profile.skillNames = override.profile.skillNames
    }

    if (override.profile.instructionScope !== undefined) {
      profile.instructionScope = override.profile.instructionScope
    }

    if (Object.keys(profile).length) {
      stored.profile = profile
    }
  }

  return stored
}

export const decodeAgentOverride = (stored: StoredAgentOverride): AgentOverride => {
  const override: AgentOverride = {}

  if (stored.description !== undefined) {
    override.description = stored.description
  }

  if (stored.model !== undefined) {
    override.model = parseModelValue(stored.model)
  }

  if (stored.effort !== undefined) {
    override.effort = stored.effort || null
  }

  if (stored.prompt !== undefined) {
    override.prompt = stored.prompt
  }

  if (stored.profile) {
    override.profile = { ...stored.profile }
  }

  return override
}

/** Applies a partial override to a built-in row, leaving fields the override does not name alone. */
export const applyAgentOverride = <T extends Agent>(row: T, override: AgentOverride): T => {
  const profile = override.profile

  return {
    ...row,
    description: override.description ?? row.description,
    model: override.model !== undefined ? override.model : row.model,
    effort: override.effort !== undefined ? override.effort : row.effort,
    prompt: override.prompt ?? row.prompt,
    profile: profile
      ? {
          tools: profile.tools ?? row.profile.tools,
          skillScope: profile.skillScope ?? row.profile.skillScope,
          skillNames: profile.skillNames ?? row.profile.skillNames,
          instructionScope: profile.instructionScope ?? row.profile.instructionScope,
        }
      : row.profile,
  }
}
