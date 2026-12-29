import type { AgentRow } from '../../../shared/agents/profile.js'
import type {
  ChatAgentRef,
  ChatContainer,
  ChatSessionRef,
  ChatSessionSummary,
} from '../../../shared/chat/chat.js'
import type { SquadRow } from '../../../shared/squads/squad.js'
import { escapePlainTextAsHtml, parseMentionHtml } from 'pxd/utils/mention-html'
import { isAgentId } from '../../../shared/agents/profile.js'
import {
  chatSessionIdPattern,
  maxChatAgentRefs,
  maxChatSessionRefs,
} from '../../../shared/chat/chat.js'
import { bestFuzzyScore } from '../../../shared/chat/fuzzy.js'
import { escapeXmlAttr, escapeXmlText } from '../../../shared/core/xml.js'

const maxSessionSuggestions = 5
const maxAgentSuggestions = 6

const sessionChipHtml = (ref: ChatSessionRef) =>
  `<mention key="${escapeXmlAttr(ref.sessionId)}" data-kind="session">${escapeXmlText(ref.title)}</mention>`

const sessionMentionHtml = (refs: readonly ChatSessionRef[]) => refs.map(sessionChipHtml).join(' ')

const agentChipHtml = (ref: ChatAgentRef) =>
  `<mention key="${escapeXmlAttr(ref.agentId)}" data-kind="agent">${escapeXmlText(ref.name)}</mention>`

const agentMentionHtml = (refs: readonly ChatAgentRef[]) => refs.map(agentChipHtml).join(' ')

/** File chips carry their absolute path as both key and label. */
export const fileMentionHtml = (paths: readonly string[]) =>
  paths
    .map((path) => `<mention key="${escapeXmlAttr(path)}">${escapeXmlText(path)}</mention>`)
    .join(' ')

/** Parses composer mention HTML once to derive session/agent counts and capped agent references. */
export const inspectMentionHtml = (
  html: string,
  currentSessionId?: string,
): { sessionRefCount: number; agentRefCount: number; agentRefs: ChatAgentRef[] } => {
  if (!html || !html.includes('<mention')) {
    return { sessionRefCount: 0, agentRefCount: 0, agentRefs: [] }
  }

  const sessionIds = new Set<string>()
  const agentIds = new Set<string>()
  const agentRefs: ChatAgentRef[] = []

  for (const token of parseMentionHtml(html)) {
    if (token.type !== 'mention') {
      continue
    }

    const kind = token.data?.kind

    if (kind === 'session') {
      if (chatSessionIdPattern.test(token.key) && token.key !== currentSessionId) {
        sessionIds.add(token.key)
      }
    } else if (kind === 'agent' && isAgentId(token.key) && !agentIds.has(token.key)) {
      agentIds.add(token.key)

      if (agentRefs.length < maxChatAgentRefs) {
        agentRefs.push({ agentId: token.key, name: token.label })
      }
    }
  }

  return {
    sessionRefCount: sessionIds.size,
    agentRefCount: agentIds.size,
    agentRefs,
  }
}

/** Counts unique valid non-self session chips in composer mention HTML without capping. */
export const countSessionRefs = (html: string, currentSessionId?: string): number => {
  if (!html.includes('data-kind="session"')) {
    return 0
  }

  const tokens = parseMentionHtml(html)
  const seen = new Set<string>()

  for (const token of tokens) {
    if (token.type !== 'mention' || token.data?.kind !== 'session') {
      continue
    }

    const sessionId = token.key

    if (chatSessionIdPattern.test(sessionId) && sessionId !== currentSessionId) {
      seen.add(sessionId)
    }
  }

  return seen.size
}

/** Extracts unique, valid session reference chips from composer mention HTML. */
export const extractSessionRefs = (html: string, currentSessionId?: string): ChatSessionRef[] => {
  if (!html.includes('data-kind="session"')) {
    return []
  }

  const tokens = parseMentionHtml(html)
  const seen = new Set<string>()
  const refs: ChatSessionRef[] = []

  for (const token of tokens) {
    if (token.type !== 'mention' || token.data?.kind !== 'session') {
      continue
    }

    const sessionId = token.key

    if (
      !chatSessionIdPattern.test(sessionId) ||
      sessionId === currentSessionId ||
      seen.has(sessionId)
    ) {
      continue
    }

    seen.add(sessionId)
    refs.push({ sessionId, title: token.label })

    if (refs.length >= maxChatSessionRefs) {
      break
    }
  }

  return refs
}

/** Counts unique valid agent chips in composer mention HTML without capping. */
export const countAgentRefs = (html: string): number => {
  if (!html.includes('data-kind="agent"')) {
    return 0
  }

  const seen = new Set<string>()

  for (const token of parseMentionHtml(html)) {
    if (token.type === 'mention' && token.data?.kind === 'agent' && isAgentId(token.key)) {
      seen.add(token.key)
    }
  }

  return seen.size
}

/** Extracts unique, valid agent references from composer mention HTML. */
export const extractAgentRefs = (html: string): ChatAgentRef[] => {
  if (!html.includes('data-kind="agent"')) {
    return []
  }

  const seen = new Set<string>()
  const refs: ChatAgentRef[] = []

  for (const token of parseMentionHtml(html)) {
    if (token.type !== 'mention' || token.data?.kind !== 'agent' || !isAgentId(token.key)) {
      continue
    }

    if (seen.has(token.key)) {
      continue
    }

    seen.add(token.key)
    refs.push({ agentId: token.key, name: token.label })

    if (refs.length >= maxChatAgentRefs) {
      break
    }
  }

  return refs
}

/** Rebuilds mention HTML from plain prompt text and stored references for editing. */
export const restorePromptHtml = (
  text: string,
  refs: readonly ChatSessionRef[],
  agentRefs: readonly ChatAgentRef[] = [],
): string => {
  if (!refs.length && !agentRefs.length) {
    return escapePlainTextAsHtml(text)
  }

  const candidates = [
    ...refs
      .filter((ref) => ref.title)
      .map((ref) => ({
        key: `session:${ref.sessionId}`,
        label: ref.title,
        chip: sessionChipHtml(ref),
      })),
    ...agentRefs
      .filter((ref) => ref.name)
      .map((ref) => ({
        key: `agent:${ref.agentId}`,
        label: ref.name,
        chip: agentChipHtml(ref),
      })),
  ].sort((left, right) => right.label.length - left.label.length)
  const remaining = new Set(candidates.map((entry) => entry.key))
  const parts: string[] = []
  let cursor = 0

  while (cursor < text.length) {
    let matched: (typeof candidates)[number] | undefined
    let matchedToken = ''

    for (const entry of candidates) {
      if (!remaining.has(entry.key)) {
        continue
      }

      const token = `@${entry.label}`

      if (!text.startsWith(token, cursor)) {
        continue
      }

      const before = cursor === 0 ? '' : text[cursor - 1]

      if (before && !/\s/.test(before)) {
        continue
      }

      matched = entry
      matchedToken = token
      break
    }

    if (matched) {
      parts.push(matched.chip)
      remaining.delete(matched.key)
      cursor += matchedToken.length
      continue
    }

    const nextAt = text.indexOf('@', cursor + 1)
    const end = nextAt === -1 ? text.length : nextAt

    parts.push(escapePlainTextAsHtml(text.slice(cursor, end)))
    cursor = end
  }

  const missingSessions = refs.filter((ref) => remaining.has(`session:${ref.sessionId}`))
  const missingAgents = agentRefs.filter((ref) => remaining.has(`agent:${ref.agentId}`))
  const prefix = [sessionMentionHtml(missingSessions), agentMentionHtml(missingAgents)]
    .filter(Boolean)
    .join(' ')
  const body = parts.join('')

  if (!prefix) {
    return body
  }

  return body ? `${prefix} ${body}` : prefix
}

type AgentMentionSuggestion = {
  id: string
  label: string
  description: string
}

/**
 * Picks up to `limit` agents for `@` completion. Squad members come first with their role as the
 * description; a squad's leader is never offered because the leader is the conversation itself.
 */
export const searchMentionAgents = (input: {
  agents: readonly AgentRow[]
  squad?: SquadRow | null
  currentAgentId?: string | null
  query: string
  sourceLabel: (row: AgentRow) => string
  nameOf: (row: AgentRow) => string
  descriptionOf: (row: AgentRow) => string
  limit?: number
}): AgentMentionSuggestion[] => {
  const limit = input.limit ?? maxAgentSuggestions
  const needle = input.query.trim()
  const squad = input.squad ?? null
  const memberOrder = new Map(
    (squad?.members ?? []).map((member, index) => [member.agentId, index]),
  )
  const memberRole = new Map<string, string>()

  for (const member of squad?.members ?? []) {
    if (member.role) {
      memberRole.set(member.agentId, member.role)
    }
  }

  const selectable = input.agents.filter((row) => {
    if (row.error || row.shadowedBy) {
      return false
    }

    return squad ? row.id !== squad.leaderId : row.id !== input.currentAgentId
  })
  const nameCounts = new Map<string, number>()

  for (const row of selectable) {
    const name = input.nameOf(row)
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  }

  const labelOf = (row: AgentRow) => {
    const name = input.nameOf(row)

    return (nameCounts.get(name) ?? 0) > 1 ? `${name} · ${input.sourceLabel(row)}` : name
  }
  const descriptionOf = (row: AgentRow) => memberRole.get(row.id) || input.descriptionOf(row)
  const toSuggestion = (row: AgentRow): AgentMentionSuggestion => ({
    id: row.id,
    label: labelOf(row),
    description: descriptionOf(row),
  })
  const orderOf = (row: AgentRow) => memberOrder.get(row.id) ?? Number.MAX_SAFE_INTEGER

  if (!needle) {
    return [...selectable]
      .sort((left, right) => orderOf(left) - orderOf(right))
      .slice(0, limit)
      .map(toSuggestion)
  }

  const scored: { row: AgentRow; score: number }[] = []

  for (const row of selectable) {
    const match = bestFuzzyScore(needle, [labelOf(row), row.name, row.id, descriptionOf(row)])

    if (match <= 0) {
      continue
    }

    scored.push({ row, score: match + (memberOrder.has(row.id) ? 3 : 0) })
  }

  scored.sort((left, right) => right.score - left.score)

  return scored.slice(0, limit).map((entry) => toSuggestion(entry.row))
}

type SessionMentionSuggestion = {
  id: string
  title: string
  description: string
}

const descriptionOf = (
  session: ChatSessionSummary,
  containerLabel: string,
  archivedLabel: string,
) => {
  const parts: string[] = []

  if (containerLabel) {
    parts.push(containerLabel)
  }

  if (session.archived) {
    parts.push(archivedLabel)
  }

  return parts.join(' · ')
}

/**
 * Picks up to `limit` conversations for `@` completion.
 * Empty queries perform a single early-exit scan over the pre-sorted list; archived chats appear only while searching.
 */
export const searchMentionSessions = (input: {
  sessions: readonly ChatSessionSummary[]
  containers: ReadonlyMap<string, ChatContainer>
  currentSessionId?: string
  currentContainerId?: string
  query: string
  untitled: string
  archivedLabel: string
  containerLabel: (container: ChatContainer) => string
  limit?: number
}): SessionMentionSuggestion[] => {
  const limit = input.limit ?? maxSessionSuggestions
  const needle = input.query.trim()

  const labelFor = (containerId: string) => {
    const container = input.containers.get(containerId)

    return container ? input.containerLabel(container) : ''
  }

  const toSuggestion = (session: ChatSessionSummary): SessionMentionSuggestion => ({
    id: session.id,
    title: session.title || input.untitled,
    description: descriptionOf(session, labelFor(session.containerId), input.archivedLabel),
  })

  if (!needle) {
    const sameContainer: ChatSessionSummary[] = []
    const otherContainers: ChatSessionSummary[] = []

    for (const session of input.sessions) {
      if (session.id === input.currentSessionId || session.archived) {
        continue
      }

      if (session.containerId === input.currentContainerId) {
        sameContainer.push(session)

        if (sameContainer.length >= limit) {
          break
        }
      } else if (otherContainers.length < limit) {
        otherContainers.push(session)
      }
    }

    return [...sameContainer, ...otherContainers].slice(0, limit).map(toSuggestion)
  }

  const scored: { session: ChatSessionSummary; score: number }[] = []

  for (const session of input.sessions) {
    if (session.id === input.currentSessionId) {
      continue
    }

    const title = session.title || input.untitled
    const container = labelFor(session.containerId)
    const match = bestFuzzyScore(needle, container ? [title, container] : [title])

    if (match <= 0) {
      continue
    }

    const sameBoost = session.containerId === input.currentContainerId ? 2 : 0
    const activeBoost = session.archived ? 0 : 1

    scored.push({ session, score: match + sameBoost + activeBoost })
  }

  scored.sort((left, right) => right.score - left.score)

  return scored.slice(0, limit).map((entry) => toSuggestion(entry.session))
}
