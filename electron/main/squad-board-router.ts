import type {
  ChatSession,
  ChatSubagentSummary,
  SquadBoardEntry,
  SquadBoardKind,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { ResolvedSquadContext } from './squad-runtime.js'
import { normalizeBoardBody, postSquadBoard } from '../../shared/chat/squad-store.js'
import { messageOf } from '../../shared/core/guards.js'
import { leaderMentionTarget, parseBoardMentions } from '../../shared/squads/mentions.js'
import { defaultSquadMaxWakeups } from '../../shared/squads/squad.js'
import { logWarn } from './log.js'

const maxWakeBodyLength = 2_000

type SquadBoardWakeFailure = {
  target: string
  reason: string
}

export type SquadBoardPostInput = {
  rootSessionId: string
  authorSessionId: string | null
  authorAgentId: string | null
  authorName: string
  kind: SquadBoardKind
  body: string
  threadId?: string | null
  replyToSeq?: number | null
  isUser?: boolean
}

export type SquadBoardPostOutcome = {
  entry: SquadBoardEntry
  woken: string[]
  skippedBudget: string[]
  failed: SquadBoardWakeFailure[]
  ignoredMentions: string[]
  availableTargets: string[]
  truncated: boolean
  peerDisabled: boolean
}

type SquadBoardRouterDeps = {
  readSession: (id: string) => ChatSession | undefined
  listChildren: (parentSessionId: string) => readonly ChatSubagentSummary[]
  rootsOf: (containerId: string) => readonly NamedRoot[]
  resolveSquadContext: (
    roots: readonly NamedRoot[],
    squadId: string | null | undefined,
  ) => Promise<ResolvedSquadContext>
  enqueue: (sessionId: string, prompt: string) => Promise<void>
  spawnMember: (input: {
    rootSession: ChatSession
    roots: readonly NamedRoot[]
    squadContext: ResolvedSquadContext
    agentId: string
    prompt: string
    title: string
  }) => Promise<void>
  emitBoard: (rootSessionId: string) => void
}

const escapeXmlAttr = (value: string): string =>
  value
    .replace(/[\r\n]+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

// Escape closing delimiter tags so board text cannot break out of the wake wrapper.
const escapeWakeBody = (value: string): string =>
  value.replace(/<\/(squad-mention|system-reminder)(\b[^>]*)>/gi, '&lt;/$1$2&gt;')

const buildWakePrompt = (entry: SquadBoardEntry, remaining: number): string => {
  const author = escapeXmlAttr(entry.authorName || 'Teammate')
  const rawBody =
    entry.body.length > maxWakeBodyLength
      ? `${entry.body.slice(0, maxWakeBodyLength)}\n... [truncated — read full #${entry.seq} with \`squad_board\` (action="read", from_seq=${entry.seq}, limit=1)]`
      : entry.body
  const body = escapeWakeBody(rawBody)

  return [
    `<squad-mention from="${author}" seq="${entry.seq}" kind="${entry.kind}">`,
    body,
    '</squad-mention>',
    '<system-reminder>',
    `You were mentioned on the squad board by ${author}. Check \`squad_note\` or \`squad_board\` if you need fuller context. Reply on \`squad_board\` only if you have concrete findings, answers, or actions to share — do not reply with bare acknowledgments. Remaining automatic squad wakeups this turn: ${remaining}.`,
    '</system-reminder>',
  ].join('\n')
}

export const createSquadBoardRouter = (deps: SquadBoardRouterDeps) => {
  const wakeupsUsed = new Map<string, number>()

  const wakeupsUsedOf = (rootSessionId: string) => wakeupsUsed.get(rootSessionId) ?? 0

  const resetWakeups = (rootSessionId: string) => {
    wakeupsUsed.delete(rootSessionId)
  }

  const rollbackWakeup = (rootSessionId: string) => {
    const current = wakeupsUsedOf(rootSessionId)

    if (current <= 1) {
      wakeupsUsed.delete(rootSessionId)
    } else {
      wakeupsUsed.set(rootSessionId, current - 1)
    }
  }

  const pickMemberSession = (
    rootSessionId: string,
    agentId: string,
  ): ChatSubagentSummary | undefined => {
    const matches = deps.listChildren(rootSessionId).filter((child) => child.agentId === agentId)

    if (!matches.length) {
      return undefined
    }

    const running = matches.find((child) => child.running)

    if (running) {
      return running
    }

    return [...matches].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0]
  }

  const post = async (input: SquadBoardPostInput): Promise<SquadBoardPostOutcome> => {
    const { body, truncated } = normalizeBoardBody(input.body)
    const rootSession = deps.readSession(input.rootSessionId)

    if (!rootSession || !rootSession.squadId) {
      const entry = postSquadBoard(input.rootSessionId, {
        authorSessionId: input.authorSessionId,
        authorAgentId: input.authorAgentId,
        authorName: input.authorName,
        kind: input.kind,
        body,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.replyToSeq ? { replyToSeq: input.replyToSeq } : {}),
      })
      deps.emitBoard(input.rootSessionId)

      return {
        entry,
        woken: [],
        skippedBudget: [],
        failed: [],
        ignoredMentions: [],
        availableTargets: [],
        truncated,
        peerDisabled: false,
      }
    }

    const roots = deps.rootsOf(rootSession.containerId)
    const squadContext = await deps.resolveSquadContext(roots, rootSession.squadId)
    const validTargets = [
      ...squadContext.roster.map((member) => member.agent.id),
      leaderMentionTarget,
    ]
    const isLeaderAuthor = input.authorSessionId === rootSession.id
    const selfTarget = input.isUser
      ? null
      : isLeaderAuthor
        ? leaderMentionTarget
        : input.authorAgentId
    const availableTargets = validTargets.filter((target) => target !== selfTarget)
    const { valid: mentions, ignored: ignoredMentions } = parseBoardMentions(
      body,
      validTargets,
      selfTarget,
    )
    const entry = postSquadBoard(input.rootSessionId, {
      authorSessionId: input.authorSessionId,
      authorAgentId: input.authorAgentId,
      authorName: input.authorName,
      kind: input.kind,
      body,
      ...(mentions.length ? { mentions } : {}),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.replyToSeq ? { replyToSeq: input.replyToSeq } : {}),
    })
    deps.emitBoard(input.rootSessionId)

    // Dispatch entries already spawn the target child session directly.
    if (!mentions.length || input.kind === 'dispatch') {
      return {
        entry,
        woken: [],
        skippedBudget: [],
        failed: [],
        ignoredMentions,
        availableTargets,
        truncated,
        peerDisabled: false,
      }
    }

    const peerCommunication = squadContext.squad?.peerCommunication ?? true

    if (!peerCommunication && !input.isUser && !isLeaderAuthor) {
      return {
        entry,
        woken: [],
        skippedBudget: [],
        failed: [],
        ignoredMentions,
        availableTargets,
        truncated,
        peerDisabled: true,
      }
    }

    const maxWakeups = squadContext.squad?.maxWakeups ?? defaultSquadMaxWakeups
    const woken: string[] = []
    const skippedBudget: string[] = []
    const failed: SquadBoardWakeFailure[] = []

    for (const target of mentions) {
      const used = wakeupsUsedOf(rootSession.id)

      if (used >= maxWakeups) {
        skippedBudget.push(target)
        continue
      }

      const nextUsed = used + 1
      wakeupsUsed.set(rootSession.id, nextUsed)
      const wakePrompt = buildWakePrompt(entry, maxWakeups - nextUsed)

      try {
        if (target === leaderMentionTarget) {
          await deps.enqueue(rootSession.id, wakePrompt)
          woken.push(leaderMentionTarget)
          continue
        }

        const existing = pickMemberSession(rootSession.id, target)

        if (existing) {
          await deps.enqueue(existing.id, wakePrompt)
          woken.push(target)
          continue
        }

        const member = squadContext.roster.find((item) => item.agent.id === target)
        const memberName = member?.agent.name ?? target
        const author = entry.authorName || 'Teammate'

        await deps.spawnMember({
          rootSession,
          roots,
          squadContext,
          agentId: target,
          prompt: wakePrompt,
          title: `[${memberName}] @mention from ${author}`,
        })
        woken.push(target)
      } catch (error) {
        rollbackWakeup(rootSession.id)
        const reason = messageOf(error)
        failed.push({ target, reason })
        logWarn('squad', 'failed to wake mentioned squad target', {
          rootSessionId: rootSession.id,
          target,
          error: reason,
        })
      }
    }

    return {
      entry,
      woken,
      skippedBudget,
      failed,
      ignoredMentions,
      availableTargets,
      truncated,
      peerDisabled: false,
    }
  }

  return { post, resetWakeups, wakeupsUsedOf }
}
