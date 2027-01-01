import type { AgentRow } from '../../shared/agents/profile.js'
import type { ChatEffortLevel, ChatModelRef, ChatSubagentSummary } from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { SquadRow } from '../../shared/squads/squad.js'
import type { AgentToolSnapshot } from '../../shared/tools/tool-catalog.js'
import {
  listLatestSharedBoard,
  listSharedNotes,
  listSharedTasks,
} from '../../shared/chat/shared-store.js'
import { multiInstanceHandles } from '../../shared/squads/mentions.js'
import { squadDelegateMembers } from '../../shared/squads/squad.js'
import {
  delegateName,
  sharedBoardName,
  sharedNoteName,
  sharedTaskName,
  subagentName,
} from '../../shared/tools/delegate.js'
import { agentsForRoots } from './agents.js'
import { squadFor } from './squads.js'
import { todoListName } from './tools/todo-list.js'

export type SquadRosterMember = {
  agent: AgentRow
  role: string
  model?: ChatModelRef | null
  effort?: ChatEffortLevel | null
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
      roster.push({
        agent,
        role: member.role || agent.description,
        ...(member.model !== undefined ? { model: member.model } : {}),
        ...(member.effort !== undefined ? { effort: member.effort } : {}),
      })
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
export const buildSharedBrief = (
  rootSessionId: string,
  children: readonly ChatSubagentSummary[] = [],
): string => {
  const tasks = listSharedTasks(rootSessionId)
  const notes = listSharedNotes(rootSessionId)
  const board = listLatestSharedBoard(rootSessionId, 6)
  const multiHandles = multiInstanceHandles(children)
  const lines: string[] = []

  if (tasks.length) {
    const byId = new Map(tasks.map((task) => [task.id, task]))
    lines.push('Shared tasks (manage with `shared_task`):')

    for (const task of tasks) {
      const owner = task.owner ? ` @${task.owner}` : ''
      const pendingDeps = (task.dependsOn ?? []).filter(
        (depId) => byId.get(depId)?.status !== 'done',
      )
      const waitText = pendingDeps.length
        ? ` (waiting on ${pendingDeps.map((depId) => `#${depId}`).join(', ')})`
        : ''
      const fileText = task.files?.length ? ` [${task.files.join(', ')}]` : ''
      lines.push(`- #${task.id} [${task.status}]${owner} ${task.title}${waitText}${fileText}`)
    }
  }

  if (multiHandles.size > 0) {
    lines.push('Active multi-instance members (address with `@<agent-id>#<n>` on `shared_board`):')

    for (const child of children) {
      const handle = multiHandles.get(child.id)

      if (!handle) {
        continue
      }

      const status = child.running ? 'running' : (child.runStatus ?? 'idle')
      lines.push(`- @${handle} (${status}) — ${child.title}`)
    }
  }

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
      const authorHandle = entry.authorSessionId
        ? multiHandles.get(entry.authorSessionId)
        : undefined
      const dispatchHandle =
        entry.kind === 'dispatch' && entry.threadId ? multiHandles.get(entry.threadId) : undefined
      const author = authorHandle
        ? `${entry.authorName || 'System'} (@${authorHandle})`
        : entry.authorName || 'System'
      const kindLabel = dispatchHandle ? `${entry.kind} → @${dispatchHandle}` : entry.kind
      const preview = entry.body.replace(/\s+/g, ' ').slice(0, 160)
      lines.push(`- #${entry.seq} [${kindLabel}] ${author}: ${preview}`)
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
    modes[sharedTaskName] = 'always'
    modes[sharedBoardName] = 'always'
    modes[todoListName] = 'off'

    if (allow !== null) {
      if (!allow.includes(sharedNoteName)) {
        allow.push(sharedNoteName)
      }

      if (!allow.includes(sharedTaskName)) {
        allow.push(sharedTaskName)
      }

      if (!allow.includes(sharedBoardName)) {
        allow.push(sharedBoardName)
      }
    }
  } else {
    modes[sharedNoteName] = 'off'
    modes[sharedTaskName] = 'off'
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
