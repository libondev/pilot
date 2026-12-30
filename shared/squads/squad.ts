import type { ChatEffortLevel, ChatModelRef } from '../chat/chat.js'
import { isChatEffortLevel, isEntityId, modelValueOf, parseModelValue } from '../chat/chat.js'
import { fallbackEntityId } from '../core/file-name.js'
import { isRecord } from '../core/guards.js'

/** Character cap for a squad's body instructions. */
export const squadPromptLimit = 20000

export const defaultSquadMaxWakeups = 12
export const squadMaxWakeupsBounds = { min: 0, max: 50 } as const

export const clampSquadMaxWakeups = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return defaultSquadMaxWakeups
  }

  return Math.max(squadMaxWakeupsBounds.min, Math.min(squadMaxWakeupsBounds.max, Math.round(value)))
}

export const parseOptionalModel = (value: unknown): ChatModelRef | null => {
  if (typeof value === 'string') {
    return parseModelValue(value)
  }

  if (
    isRecord(value) &&
    typeof value.providerId === 'string' &&
    typeof value.modelId === 'string' &&
    value.providerId.trim() &&
    value.modelId.trim()
  ) {
    return { providerId: value.providerId.trim(), modelId: value.modelId.trim() }
  }

  return null
}

export type SquadMember = {
  agentId: string
  role: string
  model?: ChatModelRef | null
  effort?: ChatEffortLevel | null
}

export type Squad = {
  id: string
  name: string
  description: string
  leaderId: string | null
  leaderModel?: ChatModelRef | null
  leaderEffort?: ChatEffortLevel | null
  members: SquadMember[]
  peerCommunication: boolean
  maxWakeups: number
  prompt: string
}

export type SquadMemberOverride = {
  model?: ChatModelRef | null
  effort?: ChatEffortLevel | null
}

export type SquadOverride = {
  leaderModel?: ChatModelRef | null
  leaderEffort?: ChatEffortLevel | null
  members?: Record<string, SquadMemberOverride>
}

export type StoredSquadMemberOverride = {
  model?: string
  effort?: ChatEffortLevel | ''
}

export type StoredSquadOverride = {
  leaderModel?: string
  leaderEffort?: ChatEffortLevel | ''
  members?: Record<string, StoredSquadMemberOverride>
}

export type SquadModelDefaults = {
  leaderModel?: ChatModelRef | null
  leaderEffort?: ChatEffortLevel | null
  members: Record<string, { model?: ChatModelRef | null; effort?: ChatEffortLevel | null }>
}

/** Members eligible for delegation; the leader runs the root session and is reached as `@leader` instead. */
export const squadDelegateMembers = (squad: Pick<Squad, 'leaderId' | 'members'>): SquadMember[] =>
  squad.leaderId
    ? squad.members.filter((member) => member.agentId !== squad.leaderId)
    : squad.members

type SquadSource = 'global' | 'workspace' | 'builtin'

export type SquadRow = Squad & {
  path: string
  source: SquadSource
  workspace: { id: string; name: string } | null
  writable: boolean
  canReveal?: boolean
  shadowedBy?: string
  error?: string
  overridden?: SquadModelDefaults
}

export const isSquadId = isEntityId

export const fallbackSquadId = (path: string): string => fallbackEntityId(path, 'squad')

export const parseSquadMembers = (value: unknown): SquadMember[] => {
  if (!Array.isArray(value)) {
    return []
  }

  const seen = new Set<string>()
  const members: SquadMember[] = []

  for (const entry of value) {
    let agentId = ''
    let role = ''
    let hasModel = false
    let model: ChatModelRef | null = null
    let hasEffort = false
    let effort: ChatEffortLevel | null = null

    if (typeof entry === 'string') {
      agentId = entry.trim()
    } else if (isRecord(entry)) {
      const rawId = typeof entry.agent === 'string' ? entry.agent : entry.agentId

      if (typeof rawId === 'string') {
        agentId = rawId.trim()
      }

      if (typeof entry.role === 'string') {
        role = entry.role.trim().slice(0, 500)
      }

      if ('model' in entry) {
        if (entry.model === null || entry.model === '') {
          hasModel = true
          model = null
        } else {
          const parsedModel = parseOptionalModel(entry.model)

          if (parsedModel) {
            hasModel = true
            model = parsedModel
          }
        }
      }

      if ('effort' in entry) {
        if (entry.effort === null || entry.effort === '') {
          hasEffort = true
          effort = null
        } else if (isChatEffortLevel(entry.effort)) {
          hasEffort = true
          effort = entry.effort
        }
      }
    }

    if (!agentId || seen.has(agentId)) {
      continue
    }

    seen.add(agentId)
    members.push({
      agentId,
      role,
      ...(hasModel ? { model } : {}),
      ...(hasEffort ? { effort } : {}),
    })
  }

  return members
}

const isOverrideModel = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 200 && (!value || parseModelValue(value) !== null)

const isOverrideEffort = (value: unknown): value is ChatEffortLevel | '' =>
  value === '' || isChatEffortLevel(value)

const parseStoredMemberOverride = (value: unknown): StoredSquadMemberOverride | null => {
  if (!isRecord(value)) {
    return null
  }

  const override: StoredSquadMemberOverride = {}

  if (isOverrideModel(value.model)) {
    override.model = value.model
  }

  if (isOverrideEffort(value.effort)) {
    override.effort = value.effort
  }

  return Object.keys(override).length ? override : null
}

const parseStoredOverride = (value: unknown): StoredSquadOverride | null => {
  if (!isRecord(value)) {
    return null
  }

  const override: StoredSquadOverride = {}

  if (isOverrideModel(value.leaderModel)) {
    override.leaderModel = value.leaderModel
  }

  if (isOverrideEffort(value.leaderEffort)) {
    override.leaderEffort = value.leaderEffort
  }

  if (isRecord(value.members)) {
    const members: Record<string, StoredSquadMemberOverride> = {}

    for (const [agentId, entry] of Object.entries(value.members)) {
      const parsed = isEntityId(agentId) ? parseStoredMemberOverride(entry) : null

      if (parsed) {
        members[agentId] = parsed
      }
    }

    if (Object.keys(members).length) {
      override.members = members
    }
  }

  return Object.keys(override).length ? override : null
}

/** Drops unreadable fields and entries, so one hand edit cannot take the whole map down. */
export const parseStoredSquadOverrides = (value: unknown): Record<string, StoredSquadOverride> => {
  if (!isRecord(value)) {
    return {}
  }

  const overrides: Record<string, StoredSquadOverride> = {}

  for (const [id, entry] of Object.entries(value)) {
    const override = isSquadId(id) ? parseStoredOverride(entry) : null

    if (override) {
      overrides[id] = override
    }
  }

  return overrides
}

export const storedSquadOverride = (override: SquadOverride): StoredSquadOverride => {
  const stored: StoredSquadOverride = {}

  if (override.leaderModel !== undefined) {
    stored.leaderModel = modelValueOf(override.leaderModel)
  }

  if (override.leaderEffort !== undefined) {
    stored.leaderEffort = override.leaderEffort ?? ''
  }

  if (override.members) {
    const members: Record<string, StoredSquadMemberOverride> = {}

    for (const [agentId, entry] of Object.entries(override.members)) {
      const next: StoredSquadMemberOverride = {}

      if (entry.model !== undefined) {
        next.model = modelValueOf(entry.model)
      }

      if (entry.effort !== undefined) {
        next.effort = entry.effort ?? ''
      }

      if (Object.keys(next).length) {
        members[agentId] = next
      }
    }

    if (Object.keys(members).length) {
      stored.members = members
    }
  }

  return stored
}

export const decodeSquadOverride = (stored: StoredSquadOverride): SquadOverride => {
  const override: SquadOverride = {}

  if (stored.leaderModel !== undefined) {
    override.leaderModel = parseModelValue(stored.leaderModel)
  }

  if (stored.leaderEffort !== undefined) {
    override.leaderEffort = stored.leaderEffort || null
  }

  if (stored.members) {
    const members: Record<string, SquadMemberOverride> = {}

    for (const [agentId, entry] of Object.entries(stored.members)) {
      const next: SquadMemberOverride = {}

      if (entry.model !== undefined) {
        next.model = parseModelValue(entry.model)
      }

      if (entry.effort !== undefined) {
        next.effort = entry.effort || null
      }

      if (Object.keys(next).length) {
        members[agentId] = next
      }
    }

    if (Object.keys(members).length) {
      override.members = members
    }
  }

  return override
}

/** Applies a partial model/effort override to a built-in squad row. */
export const applySquadOverride = <T extends Squad>(row: T, override: SquadOverride): T => {
  const leaderModel = override.leaderModel !== undefined ? override.leaderModel : row.leaderModel
  const leaderEffort =
    override.leaderEffort !== undefined ? override.leaderEffort : row.leaderEffort
  const members = override.members
    ? row.members.map((member) => {
        const memberOverride = override.members?.[member.agentId]

        if (!memberOverride) {
          return member
        }

        const model = memberOverride.model !== undefined ? memberOverride.model : member.model
        const effort = memberOverride.effort !== undefined ? memberOverride.effort : member.effort

        return {
          ...member,
          ...(model !== undefined ? { model } : {}),
          ...(effort !== undefined ? { effort } : {}),
        }
      })
    : row.members

  return {
    ...row,
    ...(leaderModel !== undefined ? { leaderModel } : {}),
    ...(leaderEffort !== undefined ? { leaderEffort } : {}),
    members,
  }
}
