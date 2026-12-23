import type {
  ChatContainer,
  ChatSessionRef,
  ChatSessionSummary,
} from '../../../shared/chat/chat.js'
import { escapePlainTextAsHtml, parseMentionHtml } from 'pxd/utils/mention-html'
import { chatSessionIdPattern, maxChatSessionRefs } from '../../../shared/chat/chat.js'
import { bestFuzzyScore } from '../../../shared/chat/fuzzy.js'

export const maxSessionSuggestions = 5

const escapeAttr = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

const escapeText = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const sessionChipHtml = (ref: ChatSessionRef) =>
  `<mention key="${escapeAttr(ref.sessionId)}" data-kind="session">${escapeText(ref.title)}</mention>`

export const sessionMentionHtml = (refs: readonly ChatSessionRef[]) =>
  refs.map(sessionChipHtml).join(' ')

/** File chips carry their absolute path as both key and label. */
export const fileMentionHtml = (paths: readonly string[]) =>
  paths.map((path) => `<mention key="${escapeAttr(path)}">${escapeText(path)}</mention>`).join(' ')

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

/** Rebuilds mention HTML from plain prompt text and stored session references for editing. */
export const restorePromptHtml = (text: string, refs: readonly ChatSessionRef[]): string => {
  if (!refs.length) {
    return escapePlainTextAsHtml(text)
  }

  const ordered = [...refs].sort((left, right) => right.title.length - left.title.length)
  const remaining = new Set(refs.map((ref) => ref.sessionId))
  const parts: string[] = []
  let cursor = 0

  while (cursor < text.length) {
    let matchedRef: ChatSessionRef | undefined
    let matchedToken = ''

    for (const ref of ordered) {
      if (!remaining.has(ref.sessionId) || !ref.title) {
        continue
      }

      const token = `@${ref.title}`

      if (!text.startsWith(token, cursor)) {
        continue
      }

      const before = cursor === 0 ? '' : text[cursor - 1]

      if (before && !/\s/.test(before)) {
        continue
      }

      matchedRef = ref
      matchedToken = token
      break
    }

    if (matchedRef) {
      parts.push(sessionChipHtml(matchedRef))
      remaining.delete(matchedRef.sessionId)
      cursor += matchedToken.length
      continue
    }

    const nextAt = text.indexOf('@', cursor + 1)
    const end = nextAt === -1 ? text.length : nextAt

    parts.push(escapePlainTextAsHtml(text.slice(cursor, end)))
    cursor = end
  }

  const missing = refs.filter((ref) => remaining.has(ref.sessionId))

  if (!missing.length) {
    return parts.join('')
  }

  const prefix = sessionMentionHtml(missing)
  const body = parts.join('')

  return body ? `${prefix} ${body}` : prefix
}

export type SessionMentionSuggestion = {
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
