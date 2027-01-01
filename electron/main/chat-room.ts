import type { ContextBudget } from '../../shared/chat/chat-budget.js'
import type { ChatSession } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { CompactionInput, CompactionResult, FixedTokens } from './chat-compaction.js'
import type { DispatchContext } from './hooks/dispatch.js'
import type { Api, Context, Message, Model, Models } from '@earendil-works/pi-ai'
import { updateSessionPruneBefore } from '../../shared/chat/chat-compaction-store.js'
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

type CompactionRun =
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
    // A summary belongs to no reply: it is recorded on the session beside the title calls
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

type ContextRoom = {
  /** What the next request is estimated to carry. */
  estimate: () => number
  /** Re-measures what the run appended since the provider's last usage anchor. */
  reestimate: () => void
  /** Compacts or prunes before the next request when the estimate leaves the budget. */
  makeRoom: () => Promise<void>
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

  /** The bytes this conversation's next request carries, boundary included. */
  const replayOf = (live: ChatSession) => {
    const replay = contextMessages(live, deps.provider, Number.POSITIVE_INFINITY, pruneBefore)

    return deps.promptUpdate ? [...replay, promptUpdateMessage(deps.promptUpdate)] : replay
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

  const makeRoom = async () => {
    if (signal.aborted) {
      return
    }

    if (budget.autoEnabled === false || budget.trigger <= 0) {
      return
    }

    if (estimate < budget.trigger) {
      return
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
