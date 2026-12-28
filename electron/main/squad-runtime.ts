import type { AgentRow } from '../../shared/agents/profile.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { SquadRow } from '../../shared/squads/squad.js'
import type { AgentToolSnapshot } from '../../shared/tools/tool-catalog.js'
import { listLatestSharedBoard, listSharedNotes } from '../../shared/chat/shared-store.js'
import { squadDelegateMembers } from '../../shared/squads/squad.js'
import {
  delegateName,
  sharedBoardName,
  sharedNoteName,
  subagentName,
} from '../../shared/tools/delegate.js'
import { agentsForRoots } from './agents.js'
import { squadFor } from './squads.js'

export type SquadRosterMember = {
  agent: AgentRow
  role: string
}

export type ResolvedSquadContext = {
  squad: SquadRow | null
  leader: AgentRow | null
  roster: SquadRosterMember[]
  activeAgents: readonly AgentRow[]
}

export const resolveSquadContext = async (
  roots: readonly NamedRoot[],
  squadId: string | null | undefined,
): Promise<ResolvedSquadContext> => {
  const activeAgents = await agentsForRoots(roots)
  const byId = new Map(activeAgents.map((entry) => [entry.id, entry]))

  if (!squadId) {
    return { squad: null, leader: null, roster: [], activeAgents }
  }

  const squad = await squadFor(roots, squadId)

  if (!squad) {
    return { squad: null, leader: null, roster: [], activeAgents }
  }

  const leader = squad.leaderId ? (byId.get(squad.leaderId) ?? null) : null
  const roster: SquadRosterMember[] = []

  for (const member of squadDelegateMembers(squad)) {
    const agent = byId.get(member.agentId)

    if (agent) {
      roster.push({ agent, role: member.role || agent.description })
    }
  }

  return { squad, leader, roster, activeAgents }
}

/** Appends each available referenced agent to `roster` once, keeping squad roles it already has. */
export const appendRosterAgents = (
  roster: SquadRosterMember[],
  input: {
    agentIds: Iterable<string>
    availableAgents: readonly AgentRow[]
    squadRoleByAgentId: ReadonlyMap<string, string>
    selfAgentId?: string | null
  },
): AgentRow[] => {
  const seen = new Set(roster.map((entry) => entry.agent.id))
  const byId = new Map(input.availableAgents.map((agent) => [agent.id, agent]))
  const added: AgentRow[] = []

  for (const agentId of input.agentIds) {
    if (seen.has(agentId) || agentId === input.selfAgentId) {
      continue
    }

    const agent = byId.get(agentId)

    if (!agent) {
      continue
    }

    seen.add(agentId)
    roster.push({ agent, role: input.squadRoleByAgentId.get(agentId) || agent.description })
    added.push(agent)
  }

  return added
}

/**
 * Compact index of shared notes and recent board entries, attached to the delegated task prompt
 * rather than the system prompt so the member's cached prefix stays intact.
 */
export const buildSharedBrief = (rootSessionId: string): string => {
  const notes = listSharedNotes(rootSessionId)
  const board = listLatestSharedBoard(rootSessionId, 6)
  const lines: string[] = []

  if (notes.length) {
    lines.push('Shared notes (read full content with `shared_note`):')

    for (const note of notes) {
      const author = note.authorName ? ` by ${note.authorName}` : ''
      lines.push(`- ${note.name} (updated ${note.updatedAt}${author})`)
    }
  }

  if (board.length) {
    lines.push('Recent board entries (read more with `shared_board`):')

    for (const entry of board) {
      const author = entry.authorName || 'System'
      const preview = entry.body.replace(/\s+/g, ' ').slice(0, 160)
      lines.push(`- #${entry.seq} [${entry.kind}] ${author}: ${preview}`)
    }
  }

  return lines.length ? `<shared-brief>\n${lines.join('\n')}\n</shared-brief>` : ''
}

export const withSharedTools = (
  snapshot: AgentToolSnapshot,
  shared: boolean,
  options?: { squadLeader?: boolean; delegateExplicitlyOff?: boolean },
): AgentToolSnapshot => {
  const modes = { ...snapshot.modes }
  const allow = snapshot.allow === null ? null : [...snapshot.allow]

  if (shared) {
    modes[sharedNoteName] = 'always'
    modes[sharedBoardName] = 'always'

    if (allow !== null) {
      if (!allow.includes(sharedNoteName)) {
        allow.push(sharedNoteName)
      }

      if (!allow.includes(sharedBoardName)) {
        allow.push(sharedBoardName)
      }
    }
  } else {
    modes[sharedNoteName] = 'off'
    modes[sharedBoardName] = 'off'
  }

  if (options?.squadLeader) {
    const explicitlyDisabled =
      options.delegateExplicitlyOff ??
      (snapshot.allow !== null &&
        snapshot.allow.includes(delegateName) &&
        snapshot.modes[delegateName] === 'off')

    if (!explicitlyDisabled) {
      modes[delegateName] = 'always'
      modes[subagentName] = 'always'

      if (allow !== null) {
        if (!allow.includes(delegateName)) {
          allow.push(delegateName)
        }

        if (!allow.includes(subagentName)) {
          allow.push(subagentName)
        }
      }
    }
  }

  return { modes, allow }
}
