import type { AgentRow } from '../../shared/agents/profile.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { SquadRow } from '../../shared/squads/squad.js'
import type { AgentToolSnapshot } from '../../shared/tools/tool-catalog.js'
import { listLatestSquadBoard, listSquadNotes } from '../../shared/chat/squad-store.js'
import { squadDelegateMembers } from '../../shared/squads/squad.js'
import { squadBoardName, squadNoteName } from '../../shared/tools/delegate.js'
import { agentsForRoots } from './agents.js'
import { squadFor } from './squads.js'

type SquadRosterMember = {
  agent: AgentRow
  role: string
}

export type ResolvedSquadContext = {
  squad: SquadRow | null
  leader: AgentRow | null
  roster: SquadRosterMember[]
}

export const resolveSquadContext = async (
  roots: readonly NamedRoot[],
  squadId: string | null | undefined,
): Promise<ResolvedSquadContext> => {
  const activeAgents = await agentsForRoots(roots)
  const byId = new Map(activeAgents.map((entry) => [entry.id, entry]))

  if (!squadId) {
    const explore = byId.get('explore')

    return {
      squad: null,
      leader: null,
      roster: explore ? [{ agent: explore, role: explore.description }] : [],
    }
  }

  const squad = await squadFor(roots, squadId)

  if (!squad) {
    return { squad: null, leader: null, roster: [] }
  }

  const leader = squad.leaderId ? (byId.get(squad.leaderId) ?? null) : null
  const roster: SquadRosterMember[] = []

  for (const member of squadDelegateMembers(squad)) {
    const agent = byId.get(member.agentId)

    if (agent) {
      roster.push({ agent, role: member.role || agent.description })
    }
  }

  return { squad, leader, roster }
}

/**
 * Compact index of shared notes and recent board entries, attached to the delegated task prompt
 * rather than the system prompt so the member's cached prefix stays intact.
 */
export const buildSquadBrief = (rootSessionId: string): string => {
  const notes = listSquadNotes(rootSessionId)
  const board = listLatestSquadBoard(rootSessionId, 6)
  const lines: string[] = []

  if (notes.length) {
    lines.push('Shared notes (read full content with `squad_note`):')

    for (const note of notes) {
      const author = note.authorName ? ` by ${note.authorName}` : ''
      lines.push(`- ${note.name} (updated ${note.updatedAt}${author})`)
    }
  }

  if (board.length) {
    lines.push('Recent board entries (read more with `squad_board`):')

    for (const entry of board) {
      const author = entry.authorName || 'System'
      const preview = entry.body.replace(/\s+/g, ' ').slice(0, 160)
      lines.push(`- #${entry.seq} [${entry.kind}] ${author}: ${preview}`)
    }
  }

  return lines.length ? `<squad-brief>\n${lines.join('\n')}\n</squad-brief>` : ''
}

export const withSquadTools = (
  snapshot: AgentToolSnapshot,
  inSquad: boolean,
): AgentToolSnapshot => {
  const modes = { ...snapshot.modes }
  const allow = snapshot.allow === null ? null : [...snapshot.allow]

  if (inSquad) {
    modes[squadNoteName] = 'always'
    modes[squadBoardName] = 'always'

    if (allow !== null) {
      if (!allow.includes(squadNoteName)) {
        allow.push(squadNoteName)
      }

      if (!allow.includes(squadBoardName)) {
        allow.push(squadBoardName)
      }
    }
  } else {
    modes[squadNoteName] = 'off'
    modes[squadBoardName] = 'off'
  }

  return { modes, allow }
}
