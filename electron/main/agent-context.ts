import type { AgentRow } from '../../shared/agents/profile.js'
import type { ChatAgentRef, ChatSubagentSummary } from '../../shared/chat/chat.js'
import { isValidAgentRef } from '../../shared/chat/chat.js'
import { escapeXmlAttr, escapeXmlText } from '../../shared/core/xml.js'

const maxListedSubagents = 3

const formatAttrs = (attrs: readonly [string, string | undefined][]) =>
  attrs
    .flatMap(([key, value]) =>
      value === undefined || value === ''
        ? []
        : [`${key}="${escapeXmlAttr(value, { collapseNewlines: true })}"`],
    )
    .join(' ')

const subagentStatusOf = (summary: ChatSubagentSummary): string => {
  if (summary.running) {
    return summary.waiting ? 'waiting' : 'running'
  }

  return summary.runStatus ?? 'idle'
}

/**
 * Message-level `<mentioned-agents>` block: kept out of the system prompt so mentioning a new agent
 * never changes the cached prefix.
 */
export const buildMentionedAgentsContext = (input: {
  refs: readonly ChatAgentRef[]
  availableAgents: readonly AgentRow[]
  existingSubagents: readonly ChatSubagentSummary[]
  squadRoleByAgentId: ReadonlyMap<string, string>
  delegateAllowed: boolean
  /** Adds the shared-workspace guidance for a conversation whose frozen prompt carries none. */
  shared?: boolean
  selfAgentId?: string | null
}): string => {
  const seen = new Set<string>()
  const refs: ChatAgentRef[] = []

  for (const ref of input.refs) {
    if (!isValidAgentRef(ref) || ref.agentId === input.selfAgentId || seen.has(ref.agentId)) {
      continue
    }

    seen.add(ref.agentId)
    refs.push(ref)
  }

  if (!refs.length) {
    return ''
  }

  const byId = new Map(input.availableAgents.map((agent) => [agent.id, agent]))
  const intro = input.delegateAllowed
    ? [
        'The user explicitly mentioned the following agent(s) in this message. Delegate the requested work to them using `delegate` (pass `subagent_id` to continue an existing idle child session on the same task, or use `subagent` `steer`/`follow_up` while it is still running), keeping the user’s language in the delegated prompt, respecting any order or dependencies described by the user, and synthesize their results for the user.',
        ...(input.shared
          ? [
              'Shared workspace tools are available in this conversation: use `shared_note` for structured documents (plans, constraints, findings) that every delegated agent reads, and `shared_board` for the team log. `delegate` posts a `dispatch` entry on `shared_board`; mention `@<agent-id>` on `shared_board` to wake a teammate, and teammates can `@leader` to wake this conversation. Reference note names when delegating instead of repeating long context.',
            ]
          : []),
      ].join(' ')
    : 'The user mentioned the following agent(s), but delegation is disabled in this conversation. Do not pretend to delegate or invent their results; tell the user plainly that these agents cannot be used here.'
  const blocks: string[] = []

  for (const ref of refs) {
    const agent = byId.get(ref.agentId)

    if (!agent) {
      blocks.push(
        [
          `  <agent ${formatAttrs([
            ['id', ref.agentId],
            ['name', ref.name],
            ['status', 'missing'],
          ])}>`,
          '    This agent is no longer available. Tell the user it cannot be used.',
          '  </agent>',
        ].join('\n'),
      )
      continue
    }

    const role = input.squadRoleByAgentId.get(agent.id)
    const lines = [
      `  <agent ${formatAttrs([
        ['id', agent.id],
        ['name', agent.name],
        ['status', 'available'],
        ['role', role],
      ])}>`,
      `    <description>${escapeXmlText(agent.description)}</description>`,
    ]
    const children = input.existingSubagents
      .filter((summary) => summary.agentId === agent.id)
      .sort(
        (left, right) =>
          Number(right.running) - Number(left.running) ||
          right.updatedAt.localeCompare(left.updatedAt),
      )
      .slice(0, maxListedSubagents)

    for (const child of children) {
      lines.push(
        `    <existing-subagent ${formatAttrs([
          ['id', child.id],
          ['status', subagentStatusOf(child)],
          ['title', child.title],
        ])} />`,
      )
    }

    lines.push('  </agent>')
    blocks.push(lines.join('\n'))
  }

  return [intro, `<mentioned-agents>\n${blocks.join('\n')}\n</mentioned-agents>`].join('\n\n')
}
