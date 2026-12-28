import type {
  ChatSession,
  ChatSubagentSummary,
  SharedBoardEntry,
  SharedBoardKind,
} from '../../shared/chat/chat.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { ResolvedSquadContext } from './squad-runtime.js'
import { mentionedAgentIdsOf } from '../../shared/chat/chat.js'
import { normalizeBoardBody, postSharedBoard } from '../../shared/chat/shared-store.js'
import { messageOf } from '../../shared/core/guards.js'
import { leaderMentionTarget, parseBoardMentions } from '../../shared/squads/mentions.js'
import { defaultSquadMaxWakeups } from '../../shared/squads/squad.js'
import { logWarn } from './log.js'
import { appendRosterAgents } from './squad-runtime.js'

const maxWakeBodyLength = 2_000

type SharedBoardWakeFailure = {
  target: string
  reason: string
}

export type SharedBoardPostInput = {
  rootSessionId: string
  authorSessionId: string | null
  authorAgentId: string | null
  authorName: string
  kind: SharedBoardKind
  body: string
  threadId?: string | null
  replyToSeq?: number | null
}

export type SharedBoardPostOutcome = {
  entry: SharedBoardEntry
  woken: string[]
  skippedBudget: string[]
  failed: SharedBoardWakeFailure[]
  ignoredMentions: string[]
  availableTargets: string[]
  truncated: boolean
  peerDisabled: boolean
}

type SharedBoardRouterDeps = {
  readSession: (id: string) => ChatSession | undefined
  listChildren: (parentSessionId: string) => readonly ChatSubagentSummary[]
  rootsOf: (containerId: string) => readonly NamedRoot[]
  resolveSquadContext: (
    roots: readonly NamedRoot[],
    squadId: string | null | undefined,
  ) => Promise<ResolvedSquadContext>
  enqueue: (sessionId: string, prompt: string, display: string) => Promise<void>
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
  value.replace(/<\/(shared-mention|system-reminder)(\b[^>]*)>/gi, '&lt;/$1$2&gt;')

const buildWakeDisplay = (entry: SharedBoardEntry): string => {
  const author = entry.authorName || 'Teammate'
  const preview = entry.body.replace(/\s+/g, ' ').trim().slice(0, 160)

  return preview ? `[@${author} #${entry.seq}] ${preview}` : `[@${author} #${entry.seq}]`
}

const buildWakePrompt = (entry: SharedBoardEntry, remaining: number): string => {
  const author = escapeXmlAttr(entry.authorName || 'Teammate')
  const rawBody =
    entry.body.length > maxWakeBodyLength
      ? `${entry.body.slice(0, maxWakeBodyLength)}\n... [truncated — read full #${entry.seq} with \`shared_board\` (action="read", from_seq=${entry.seq}, limit=1)]`
      : entry.body
  const body = escapeWakeBody(rawBody)

  return [
    `<shared-mention from="${author}" seq="${entry.seq}" kind="${entry.kind}">`,
    body,
    '</shared-mention>',
    '<system-reminder>',
    `You were mentioned on the shared board by ${author}. Check \`shared_note\` or \`shared_board\` if you need fuller context. Reply on \`shared_board\` only if you have concrete findings, answers, or actions to share — do not reply with bare acknowledgments. Remaining automatic wakeups this turn: ${remaining}.`,
    '</system-reminder>',
  ].join('\n')
}

export const createSharedBoardRouter = (deps: SharedBoardRouterDeps) => {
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

  const post = async (input: SharedBoardPostInput): Promise<SharedBoardPostOutcome> => {
    const { body, truncated } = normalizeBoardBody(input.body)
    const rootSession = deps.readSession(input.rootSessionId)
    const quiet = (entry: SharedBoardEntry): SharedBoardPostOutcome => ({
      entry,
      woken: [],
      skippedBudget: [],
      failed: [],
      ignoredMentions: [],
      availableTargets: [],
      truncated,
      peerDisabled: false,
    })

    if (!rootSession) {
      const entry = postSharedBoard(input.rootSessionId, {
        authorSessionId: input.authorSessionId,
        authorAgentId: input.authorAgentId,
        authorName: input.authorName,
        kind: input.kind,
        body,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.replyToSeq ? { replyToSeq: input.replyToSeq } : {}),
      })
      deps.emitBoard(input.rootSessionId)

      return quiet(entry)
    }

    const roots = deps.rootsOf(rootSession.containerId)
    const squadContext = await deps.resolveSquadContext(roots, rootSession.squadId)
    const children = deps.listChildren(rootSession.id)
    const roster = [...squadContext.roster]

    appendRosterAgents(roster, {
      agentIds: [
        ...mentionedAgentIdsOf(rootSession.messages),
        ...children.flatMap((child) => (child.agentId ? [child.agentId] : [])),
      ],
      availableAgents: squadContext.activeAgents,
      squadRoleByAgentId: new Map(squadContext.roster.map((entry) => [entry.agent.id, entry.role])),
      selfAgentId: rootSession.agentId ?? null,
    })

    const shared = squadContext.squad !== null || roster.length > 0 || children.length > 0

    if (!shared) {
      const entry = postSharedBoard(input.rootSessionId, {
        authorSessionId: input.authorSessionId,
        authorAgentId: input.authorAgentId,
        authorName: input.authorName,
        kind: input.kind,
        body,
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.replyToSeq ? { replyToSeq: input.replyToSeq } : {}),
      })
      deps.emitBoard(input.rootSessionId)

      return quiet(entry)
    }

    const runContext: ResolvedSquadContext = { ...squadContext, roster }
    const validTargets = [...roster.map((member) => member.agent.id), leaderMentionTarget]
    const isLeaderAuthor = input.authorSessionId === rootSession.id
    const selfTarget = isLeaderAuthor ? leaderMentionTarget : input.authorAgentId
    const availableTargets = validTargets.filter((target) => target !== selfTarget)
    const { valid: mentions, ignored: ignoredMentions } = parseBoardMentions(
      body,
      validTargets,
      selfTarget,
    )
    const entry = postSharedBoard(input.rootSessionId, {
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
    const runnableMentions =
      !peerCommunication && !isLeaderAuthor
        ? mentions.filter((target) => target === leaderMentionTarget)
        : mentions
    const peerDisabled = runnableMentions.length < mentions.length

    if (!runnableMentions.length) {
      return {
        entry,
        woken: [],
        skippedBudget: [],
        failed: [],
        ignoredMentions,
        availableTargets,
        truncated,
        peerDisabled,
      }
    }

    const maxWakeups = squadContext.squad?.maxWakeups ?? defaultSquadMaxWakeups
    const woken: string[] = []
    const skippedBudget: string[] = []
    const failed: SharedBoardWakeFailure[] = []
    const wakeDisplay = buildWakeDisplay(entry)

    for (const target of runnableMentions) {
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
          await deps.enqueue(rootSession.id, wakePrompt, wakeDisplay)
          woken.push(leaderMentionTarget)
          continue
        }

        const existing = pickMemberSession(rootSession.id, target)

        if (existing) {
          await deps.enqueue(existing.id, wakePrompt, wakeDisplay)
          woken.push(target)
          continue
        }

        const member = roster.find((item) => item.agent.id === target)
        const memberName = member?.agent.name ?? target
        const author = entry.authorName || 'Teammate'

        await deps.spawnMember({
          rootSession,
          roots,
          squadContext: runContext,
          agentId: target,
          prompt: wakePrompt,
          title: `[${memberName}] @mention from ${author}`,
        })
        woken.push(target)
      } catch (error) {
        rollbackWakeup(rootSession.id)
        const reason = messageOf(error)
        failed.push({ target, reason })
        logWarn('shared', 'failed to wake mentioned target', {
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
      peerDisabled,
    }
  }

  return { post, resetWakeups, wakeupsUsedOf }
}
