import type { Agent, AgentProfile } from '../../shared/agents/profile.js'
import {
  agentPromptLimit,
  agentScopes,
  emptyAgentProfile,
  fallbackAgentId,
  isAgentId,
  isAgentScope,
  parseAgentSkillNames,
  parseAgentTools,
} from '../../shared/agents/profile.js'
import { isChatEffortLevel, parseModelValue } from '../../shared/chat/chat.js'
import { markdownStem } from '../../shared/core/file-name.js'
import { isRecord } from '../../shared/core/guards.js'
import { emitFrontmatter, parseFrontmatter } from './frontmatter.js'

/**
 * The markdown file an agent is: YAML frontmatter for everything machine-readable, and the body for
 * the instructions themselves. The body is sent as prompt text, which is why it is prose rather than a
 * second configuration format: a tag a person writes there reaches the model as text.
 */

/** The frontmatter keys this module owns. Anything else is carried through a rewrite untouched. */
const knownKeys = new Set([
  'id',
  'name',
  'description',
  'model',
  'effort',
  'tools',
  'skills',
  'instructions',
])

type AgentDocument = {
  agent: Agent
  /** Frontmatter keys this build does not know, kept so an older file survives a save. */
  extra: Record<string, unknown>
}

const asText = (value: unknown, limit: number): string =>
  typeof value === 'string' ? value.slice(0, limit) : ''

/** `skills:` is `{ scope, names }`; absent or unreadable inherits the catalogs. */
const parseSkills = (value: unknown): Pick<AgentProfile, 'skillScope' | 'skillNames'> => {
  if (!isRecord(value)) {
    return { skillScope: 'inherit', skillNames: [] }
  }

  return {
    skillScope: isAgentScope(value.scope) ? value.scope : 'inherit',
    skillNames: parseAgentSkillNames(value.names),
  }
}

/**
 * `instructions:` is `{ scope }`; `isolated` sends the body by itself and drops the inherited
 * instruction sources.
 */
const parseInstructionScope = (value: unknown) =>
  isRecord(value) && isAgentScope(value.scope) ? value.scope : 'inherit'

export const parseAgentDocument = (text: string, path: string): AgentDocument => {
  const parsed = parseFrontmatter<Record<string, unknown>>(text)
  const frontmatter = parsed.frontmatter
  const skills = parseSkills(frontmatter.skills)
  const agent: Agent = {
    id: isAgentId(frontmatter.id) ? frontmatter.id : fallbackAgentId(path),
    name: asText(frontmatter.name, 120).trim() || markdownStem(path),
    description: asText(frontmatter.description, 500).trim(),
    model: parseModelValue(typeof frontmatter.model === 'string' ? frontmatter.model : null),
    effort: isChatEffortLevel(frontmatter.effort) ? frontmatter.effort : null,
    prompt: parsed.body.trim().slice(0, agentPromptLimit),
    profile: {
      ...emptyAgentProfile(),
      tools: parseAgentTools(frontmatter.tools),
      ...skills,
      instructionScope: parseInstructionScope(frontmatter.instructions),
    },
  }
  const extra = Object.fromEntries(
    Object.entries(frontmatter).filter(([key]) => !knownKeys.has(key)),
  )

  return { agent, extra }
}

/**
 * Builds the file from the agent plus the unknown keys the original carried. The output is
 * deterministic, so an unchanged agent saves byte for byte. YAML comments are the one thing a rewrite
 * cannot keep.
 */
export const serializeAgentDocument = (
  agent: Agent,
  extra: Record<string, unknown> = {},
): string => {
  const profile = agent.profile
  const entries: [string, unknown][] = [
    ['id', agent.id],
    ['name', agent.name],
  ]

  if (agent.description) {
    entries.push(['description', agent.description])
  }

  if (agent.model) {
    entries.push(['model', `${agent.model.providerId}/${agent.model.modelId}`])
  }

  if (agent.effort !== null) {
    entries.push(['effort', agent.effort])
  }

  const toolEntries = Object.entries(profile.tools)

  if (toolEntries.length) {
    // A plain list when every mode is the global one; otherwise a map whose keys are the whole list
    const list = toolEntries.every(([, mode]) => mode === 'inherit')
    entries.push(['tools', list ? toolEntries.map(([name]) => name) : { ...profile.tools }])
  }

  if (profile.skillScope === 'isolated') {
    entries.push(['skills', { scope: 'isolated', names: [...profile.skillNames] }])
  }

  if (profile.instructionScope === 'isolated') {
    entries.push(['instructions', { scope: 'isolated' }])
  }

  for (const [key, value] of Object.entries(extra)) {
    // The known ones are emitted above from their parsed value; a stray duplicate would read twice
    if (!knownKeys.has(key)) {
      entries.push([key, value])
    }
  }

  return `---\n${emitFrontmatter(entries)}\n---\n\n${agent.prompt.trim()}\n`
}

/**
 * A form payload from the window, cleaned the same way a file is. Nothing here trusts the renderer:
 * the file it produces is what every later run reads.
 */
export const parseAgentInput = (value: unknown, path: string): Agent => {
  if (!isRecord(value)) {
    return parseAgentDocument('', path).agent
  }

  const profile = isRecord(value.profile) ? value.profile : {}
  const id = isAgentId(value.id) ? value.id : fallbackAgentId(path)
  const modelText =
    isRecord(value.model) &&
    typeof value.model.providerId === 'string' &&
    typeof value.model.modelId === 'string'
      ? `${value.model.providerId}/${value.model.modelId}`
      : null
  const model = parseModelValue(modelText)
  const skillNames = parseAgentSkillNames(profile.skillNames)

  return {
    id,
    name: asText(value.name, 120).trim() || markdownStem(path),
    description: asText(value.description, 500).trim(),
    model,
    effort: isChatEffortLevel(value.effort) ? value.effort : null,
    prompt: asText(value.prompt, agentPromptLimit),
    profile: {
      ...emptyAgentProfile(),
      tools: parseAgentTools(profile.tools),
      skillScope: agentScopes.find((scope) => scope === profile.skillScope) ?? 'inherit',
      skillNames,
      instructionScope:
        agentScopes.find((scope) => scope === profile.instructionScope) ?? 'inherit',
    },
  }
}
