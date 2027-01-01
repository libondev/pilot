import type { ChatEffortLevel, ChatModelRef } from '../../shared/chat/chat.js'
import type { Squad } from '../../shared/squads/squad.js'
import { isChatEffortLevel, modelValueOf } from '../../shared/chat/chat.js'
import { markdownStem } from '../../shared/core/file-name.js'
import { isRecord } from '../../shared/core/guards.js'
import {
  clampSquadMaxWakeups,
  defaultSquadMaxWakeups,
  fallbackSquadId,
  isSquadId,
  parseOptionalModel,
  parseSquadMembers,
  squadPromptLimit,
} from '../../shared/squads/squad.js'
import { emitFrontmatter, parseFrontmatter } from './frontmatter.js'

const knownKeys = new Set([
  'id',
  'name',
  'description',
  'leader',
  'leader_model',
  'leader_effort',
  'members',
  'peer_communication',
  'max_wakeups',
])

type SquadDocument = {
  squad: Squad
  extra: Record<string, unknown>
}

const asText = (value: unknown, limit: number): string =>
  typeof value === 'string' ? value.slice(0, limit) : ''

const parseOptionalFieldModel = (
  record: Record<string, unknown>,
  key: string,
): ChatModelRef | null | undefined => {
  if (!(key in record)) {
    return undefined
  }

  const raw = record[key]

  if (raw === null || raw === '') {
    return null
  }

  return parseOptionalModel(raw) ?? undefined
}

const parseOptionalFieldEffort = (
  record: Record<string, unknown>,
  key: string,
): ChatEffortLevel | null | undefined => {
  if (!(key in record)) {
    return undefined
  }

  const raw = record[key]

  if (raw === null || raw === '') {
    return null
  }

  return isChatEffortLevel(raw) ? raw : undefined
}

export const parseSquadDocument = (text: string, path: string): SquadDocument => {
  const parsed = parseFrontmatter<Record<string, unknown>>(text)
  const frontmatter = parsed.frontmatter
  const leaderRaw = typeof frontmatter.leader === 'string' ? frontmatter.leader.trim() : ''
  const leaderModel = parseOptionalFieldModel(frontmatter, 'leader_model')
  const leaderEffort = parseOptionalFieldEffort(frontmatter, 'leader_effort')
  const squad: Squad = {
    id: isSquadId(frontmatter.id) ? frontmatter.id : fallbackSquadId(path),
    name: asText(frontmatter.name, 120).trim() || markdownStem(path),
    description: asText(frontmatter.description, 500).trim(),
    leaderId: leaderRaw || null,
    ...(leaderModel !== undefined ? { leaderModel } : {}),
    ...(leaderEffort !== undefined ? { leaderEffort } : {}),
    members: parseSquadMembers(frontmatter.members),
    peerCommunication: frontmatter.peer_communication === false ? false : true,
    maxWakeups: clampSquadMaxWakeups(frontmatter.max_wakeups),
    prompt: parsed.body.trim().slice(0, squadPromptLimit),
  }
  const extra = Object.fromEntries(
    Object.entries(frontmatter).filter(([key]) => !knownKeys.has(key)),
  )

  return { squad, extra }
}

export const serializeSquadDocument = (
  squad: Squad,
  extra: Record<string, unknown> = {},
): string => {
  const entries: [string, unknown][] = [
    ['id', squad.id],
    ['name', squad.name],
  ]

  if (squad.description) {
    entries.push(['description', squad.description])
  }

  if (squad.leaderId) {
    entries.push(['leader', squad.leaderId])
  }

  if (squad.leaderModel !== undefined) {
    entries.push(['leader_model', squad.leaderModel ? modelValueOf(squad.leaderModel) : null])
  }

  if (squad.leaderEffort !== undefined) {
    entries.push(['leader_effort', squad.leaderEffort])
  }

  if (squad.members.length) {
    entries.push([
      'members',
      squad.members.map((member) => {
        const entry: Record<string, string | null> = { agent: member.agentId }

        if (member.role) {
          entry.role = member.role
        }

        if (member.model !== undefined) {
          entry.model = member.model ? modelValueOf(member.model) : null
        }

        if (member.effort !== undefined) {
          entry.effort = member.effort
        }

        return entry
      }),
    ])
  }

  if (!squad.peerCommunication) {
    entries.push(['peer_communication', false])
  }

  if (squad.maxWakeups !== defaultSquadMaxWakeups) {
    entries.push(['max_wakeups', squad.maxWakeups])
  }

  for (const [key, value] of Object.entries(extra)) {
    if (!knownKeys.has(key)) {
      entries.push([key, value])
    }
  }

  return `---\n${emitFrontmatter(entries)}\n---\n\n${squad.prompt.trim()}\n`
}

export const parseSquadInput = (value: unknown, path: string): Squad => {
  if (!isRecord(value)) {
    return parseSquadDocument('', path).squad
  }

  const id = isSquadId(value.id) ? value.id : fallbackSquadId(path)
  const leaderRaw = typeof value.leaderId === 'string' ? value.leaderId.trim() : ''
  const leaderModel = parseOptionalFieldModel(value, 'leaderModel')
  const leaderEffort = parseOptionalFieldEffort(value, 'leaderEffort')

  return {
    id,
    name: asText(value.name, 120).trim() || markdownStem(path),
    description: asText(value.description, 500).trim(),
    leaderId: leaderRaw || null,
    ...(leaderModel !== undefined ? { leaderModel } : {}),
    ...(leaderEffort !== undefined ? { leaderEffort } : {}),
    members: parseSquadMembers(value.members),
    peerCommunication: value.peerCommunication === false ? false : true,
    maxWakeups: clampSquadMaxWakeups(value.maxWakeups),
    prompt: asText(value.prompt, squadPromptLimit),
  }
}
