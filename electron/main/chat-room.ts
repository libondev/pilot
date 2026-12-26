import type { ContextBudget } from '../../shared/chat/chat-budget.js'
import type { ChatContextCompaction, ChatSession } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { CompactionInput, CompactionResult, FixedTokens } from './chat-compaction.js'
import type { DispatchContext } from './hooks/dispatch.js'
import type { Api, Context, Message, Model, Models } from '@earendil-works/pi-ai'
import {
  updateSessionCompaction,
  updateSessionPruneBefore,
} from '../../shared/chat/chat-compaction-store.js'
import { addSessionUsage, readChatSession } from '../../shared/chat/chat-store.js'
import {
  compactContext,
  contextMessages,
  estimateContextTokensFromAnchor,
  promptUpdateMessage,
} from './chat-compaction.js'
import { keepToolTurns, pruneBoundaryOf } from './chat-prune.js'
import { dispatch } from './hooks/dispatch.js'
import { emitHookEvent } from './hooks/emit.js'
import { logInfo } from './log.js'

export type CompactionRun =
  | { kind: 'blocked'; blocked: string; additionalContext: string[] }
  | { kind: 'done'; additionalContext: string[]; result: CompactionResult }

/**
 * PreCompact → compactContext → PostCompact, shared by the automatic and manual paths. A block is
 * returned rather than thrown: each caller decides whether that becomes a failed result or an error.
 */
export const runCompaction = async (input: {
  trigger: 'auto' | 'manual'
  before: DispatchContext
  after: DispatchContext
  request: () => CompactionInput | Promise<CompactionInput>
}): Promise<CompactionRun> => {
  const pre = await dispatch(
    'PreCompact',
    { hook_event_name: 'PreCompact', trigger: input.trigger, custom_instructions: '' },
    input.before,
  )

  if (pre.blockReason) {
    return { kind: 'blocked', blocked: pre.blockReason, additionalContext: pre.additionalContext }
  }

  const result = await compactContext({
    ...(await input.request()),
    // A summary belongs to no reply: it is recorded on the session beside the title and chip calls
    onUsage: (requests) => {
      for (const request of requests) {
        addSessionUsage(input.before.sessionId, request)
      }
    },
  })

  if (result.status === 'compacted') {
    emitHookEvent(
      'PostCompact',
      { hook_event_name: 'PostCompact', trigger: input.trigger },
      input.after,
    )
  }

  return { kind: 'done', additionalContext: pre.additionalContext, result }
}

type PendingBackground = {
  compaction: ChatContextCompaction
  snapshotSeq: number
  additionalContext: string[]
}

export type ContextRoom = {
  /** What the next request is estimated to carry. */
  estimate: () => number
  /** Re-measures what the run appended since the provider's last usage anchor. */
  reestimate: () => void
  /** Compacts or prunes before the next request when the estimate leaves the budget. */
  makeRoom: () => Promise<void>
  /** Starts a non-blocking background summary when estimate sits in the lead band. */
  maybeStartBackground: () => void
  /** Applies or defers persistence of background compaction when a run ends normally. */
  flushBackground: () => void
  /** The overflow retry path: one summary for the whole history as it stands. */
  compactNow: () => Promise<CompactionResult>
  /** True once for the request right after a fresh compaction, whose prefix is expected cold. */
  takeCompactionFresh: () => boolean
}

export type ContextRoomDeps = {
  session: ChatSession
  provider: ModelProvider
  models: Models
  model: Model<Api>
  systemPrompt: string
  tools: Context['tools']
  fixed: FixedTokens
  budget: ContextBudget
  signal: AbortSignal
  /** The stored prune boundary when the run started. */
  initialPruneBefore: number
  /** The run's replay transcript, which a compaction or prune rewrites. */
  messages: () => Message[]
  setMessages: (messages: Message[]) => void
  /** The context update this run appends after the replay; kept when the replay is rebuilt. */
  promptUpdate?: string | null
  hookCtx: () => DispatchContext
  /** Forces the in-flight reply's parts to disk before a replay reads the reply row. */
  snapshotReply: () => void
  pushHookContext: (text: string) => void
  /** Mirrors blocking compaction in flight onto the run state the window reads. */
  setCompacting: (compacting: boolean) => void
  /** Notifies the host runtime when a background compaction starts or settles. */
  onBackgroundCompaction?: (controller: AbortController | undefined) => void
  runCompaction: typeof runCompaction
}

export const createContextRoom = (deps: ContextRoomDeps): ContextRoom => {
  const { session, fixed, budget, signal } = deps
  let estimate = estimateContextTokensFromAnchor(deps.messages(), fixed)
  /** A fresh compaction rewrites the prefix on purpose, so the request after it is expected cold. */
  let compactionFresh = false
  /** The stored boundary, not one worked out from the history: recomputing it would end the cache. */
  let pruneBefore = deps.initialPruneBefore
  /** Whatever the estimate was at the last attempt: a compaction is not retried until it is earned. */
  let lastCompactAt = 0
  let lastBackgroundAt = 0
  let runFinished = false
  let pendingBackground: PendingBackground | undefined
  let backgroundJob: { controller: AbortController; promise: Promise<void> } | undefined

  const clearBackgroundJob = (target: AbortController) => {
    if (backgroundJob?.controller === target) {
      backgroundJob = undefined
    }
  }

  /** The bytes this conversation's next request carries, boundary included. */
  const replayOf = (live: ChatSession) => {
    const replay = contextMessages(live, deps.provider, Number.POSITIVE_INFINITY, pruneBefore)

    return deps.promptUpdate ? [...replay, promptUpdateMessage(deps.promptUpdate)] : replay
  }

  const persistIfFresh = (pending: PendingBackground): ChatSession | null => {
    const live = readChatSession(session.id, { unfinished: true })

    if (!live) {
      return null
    }

    // Rollback or edit-resend removed the snapshot's boundary message: drop the stale summary.
    if (!live.messages.some((message) => message.seq === pending.snapshotSeq)) {
      logInfo('chat', 'background compaction dropped as stale (snapshot removed)', {
        sessionId: session.id,
        snapshotSeq: pending.snapshotSeq,
      })

      return null
    }

    if ((live.compaction?.compactedSeq ?? 0) >= pending.compaction.compactedSeq) {
      logInfo('chat', 'background compaction dropped as stale (superseded)', {
        sessionId: session.id,
        cutSeq: pending.compaction.compactedSeq,
        currentSeq: live.compaction?.compactedSeq,
      })

      return null
    }

    if (!updateSessionCompaction(session.id, pending.compaction)) {
      return null
    }

    live.compaction = pending.compaction

    return live
  }

  const applyPendingBackground = (): boolean => {
    const pending = pendingBackground

    if (!pending) {
      return false
    }

    pendingBackground = undefined
    const updated = persistIfFresh(pending)

    if (!updated) {
      return false
    }

    if (pending.additionalContext.length > 0) {
      deps.pushHookContext(pending.additionalContext.join('\n\n'))
    }

    session.compaction = pending.compaction
    compactionFresh = true
    deps.setMessages(replayOf(updated))
    estimate = estimateContextTokensFromAnchor(deps.messages(), fixed)

    return true
  }

  const compact = async (estimateBefore: number): Promise<CompactionResult> => {
    deps.setCompacting(true)

    try {
      const outcome = await deps.runCompaction({
        trigger: 'auto',
        before: deps.hookCtx(),
        after: deps.hookCtx(),
        request: () => ({
          session,
          provider: deps.provider,
          models: deps.models,
          model: deps.model,
          systemPrompt: deps.systemPrompt,
          tools: deps.tools,
          fixed,
          budget,
          signal,
          pruneBefore,
          estimateBefore,
          automatic: true,
        }),
      })

      if (outcome.kind === 'blocked') {
        return { status: 'failed', reason: 'aborted', detail: outcome.blocked }
      }

      if (outcome.additionalContext.length) {
        deps.pushHookContext(outcome.additionalContext.join('\n\n'))
      }

      const result = outcome.result

      if (result.status === 'compacted') {
        session.compaction = result.compaction
        compactionFresh = true

        // The reply row already holds this run's rounds; nothing has to be spliced in
        const live = readChatSession(session.id, { unfinished: true })

        if (live) {
          deps.setMessages(replayOf(live))
        }

        estimate = estimateContextTokensFromAnchor(deps.messages(), fixed)
      }

      return result
    } finally {
      deps.setCompacting(false)
    }
  }

  const maybeStartBackground = () => {
    const bgTrigger = budget.backgroundTrigger ?? 0

    if (
      signal.aborted ||
      runFinished ||
      budget.autoEnabled === false ||
      bgTrigger <= 0 ||
      budget.trigger <= 0 ||
      estimate < bgTrigger ||
      estimate >= budget.trigger ||
      backgroundJob !== undefined ||
      pendingBackground !== undefined ||
      estimate - lastBackgroundAt < budget.minReduction
    ) {
      return
    }

    deps.snapshotReply()

    const snapshot = readChatSession(session.id, { unfinished: true })
    const snapshotSeq = snapshot?.messages.at(-1)?.seq

    if (!snapshot || snapshotSeq === undefined) {
      return
    }

    lastBackgroundAt = estimate

    const bgController = new AbortController()
    const onRunAbort = () => bgController.abort()

    signal.addEventListener('abort', onRunAbort, { once: true })
    deps.onBackgroundCompaction?.(bgController)

    const estimateBefore = estimate
    const promise = (async () => {
      try {
        const outcome = await deps.runCompaction({
          trigger: 'auto',
          before: deps.hookCtx(),
          after: deps.hookCtx(),
          request: () => ({
            session: snapshot,
            provider: deps.provider,
            models: deps.models,
            model: deps.model,
            systemPrompt: deps.systemPrompt,
            tools: deps.tools,
            fixed,
            budget,
            signal: bgController.signal,
            pruneBefore,
            estimateBefore,
            automatic: true,
            persist: false,
            upToSeq: snapshotSeq,
          }),
        })

        if (bgController.signal.aborted || outcome.kind !== 'done') {
          return
        }

        if (outcome.result.status !== 'compacted') {
          return
        }

        const pending: PendingBackground = {
          compaction: outcome.result.compaction,
          snapshotSeq,
          additionalContext: outcome.additionalContext,
        }

        if (runFinished) {
          persistIfFresh(pending)
        } else {
          pendingBackground = pending
        }
      } catch {
        // Background compaction is opportunistic; failures never disturb the live run.
      } finally {
        signal.removeEventListener('abort', onRunAbort)
        deps.onBackgroundCompaction?.(undefined)
        clearBackgroundJob(bgController)
      }
    })()

    backgroundJob = { controller: bgController, promise }
  }

  const flushBackground = () => {
    runFinished = true

    if (pendingBackground) {
      const pending = pendingBackground
      pendingBackground = undefined
      persistIfFresh(pending)
    }
  }

  const makeRoom = async () => {
    if (signal.aborted) {
      return
    }

    // Apply a completed background summary at this safe turn boundary before sending again.
    if (pendingBackground) {
      applyPendingBackground()
    }

    if (budget.autoEnabled === false || budget.trigger <= 0) {
      return
    }

    if (estimate < budget.trigger) {
      maybeStartBackground()

      return
    }

    // Reuse an in-flight background summary instead of firing a duplicate request.
    if (backgroundJob) {
      deps.setCompacting(true)

      try {
        await backgroundJob.promise
      } finally {
        deps.setCompacting(false)
      }

      if (signal.aborted) {
        return
      }

      if (pendingBackground) {
        applyPendingBackground()
      }

      if (estimate < budget.trigger) {
        return
      }
    }

    // A summary costs a model call, so it repeats only after the history grew back by minReduction
    if (estimate - lastCompactAt >= budget.minReduction) {
      lastCompactAt = estimate

      // The replay below reads this row, so what the run has written has to be in it
      deps.snapshotReply()

      const result = await compact(estimate)

      if (result.status === 'compacted') {
        // `compact` replaced the replay with the summary; there is nothing left to prune
        return
      }
    }

    // The boundary moves only when the turn it protects ages out of the kept window. Working it out
    // afresh each turn would rewrite the middle of the prompt and end everything cached after it.
    const boundary = pruneBoundaryOf(session.messages, keepToolTurns)

    if (boundary <= pruneBefore) {
      return
    }

    pruneBefore = boundary
    updateSessionPruneBefore(session.id, boundary)

    // The boundary changes the replay, and this run's own rounds live in the reply row by now
    deps.snapshotReply()

    const live = readChatSession(session.id, { unfinished: true })

    if (live) {
      deps.setMessages(replayOf(live))
    }

    estimate = estimateContextTokensFromAnchor(deps.messages(), fixed)
  }

  return {
    estimate: () => estimate,
    reestimate: () => {
      estimate = estimateContextTokensFromAnchor(deps.messages(), fixed)
    },
    makeRoom,
    maybeStartBackground,
    flushBackground,
    compactNow: () => compact(estimate),
    takeCompactionFresh: () => {
      if (!compactionFresh) {
        return false
      }

      compactionFresh = false

      return true
    },
  }
}
