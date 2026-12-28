import { fallbackEntityId, isEntityId } from '../core/file-name.js'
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

export type SquadMember = {
  agentId: string
  role: string
}

export type Squad = {
  id: string
  name: string
  description: string
  leaderId: string | null
  members: SquadMember[]
  peerCommunication: boolean
  maxWakeups: number
  prompt: string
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
    }

    if (!agentId || seen.has(agentId)) {
      continue
    }

    seen.add(agentId)
    members.push({ agentId, role })
  }

  return members
}
