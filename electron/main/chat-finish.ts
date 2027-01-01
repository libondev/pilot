import type {
  ChatFileChange,
  ChatPart,
  ChatSession,
  ChatUsageRequest,
} from '../../shared/chat/chat.js'
import type { ProviderFailure } from '../../shared/providers/provider-failure.js'
import type { ReplyWriter } from './chat-reply.js'
import type { ChatRun } from './chat-runtime.js'
import type { TranscriptEntry } from './chat-transcript.js'
import type { PromptSizes } from './chat-usage.js'
import type { DispatchContext } from './hooks/dispatch.js'
import type { AssistantMessage, Message } from '@earendil-works/pi-ai'
import { contentText } from '@earendil-works/pi-ai'
import { finishRun, readChatSession, saveReplyParts } from '../../shared/chat/chat-store.js'
import { toolResultText } from '../../shared/chat/tool-result.js'
import { AppError } from '../../shared/core/app-error.js'
import { messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { providerFailureText } from '../../shared/providers/provider-failure.js'
import { instanceId } from './chat-instance.js'
import { withNewPart, withTextDelta } from './chat-parts.js'
import { appendedTranscript } from './chat-transcript.js'
import { replyUsageOf } from './chat-usage.js'
import { checkpointWindow, commitTurn } from './checkpoints.js'
import { dispatch } from './hooks/dispatch.js'
import { emitHookEvent } from './hooks/emit.js'
import { logError, logWarn } from './log.js'
import { lastProviderFailure } from './provider-fetch.js'

const isResultFor = (message: Message, callId: string) =>
  message.role === 'toolResult' && message.toolCallId === callId

/**
 * A continued turn answers the same prompt, so its summary replaces the earlier half: first status,
 * whole counts.
 */
const mergeChanges = (
  earlier: readonly ChatFileChange[],
  later: readonly ChatFileChange[],
): ChatFileChange[] => {
  if (!later.length) {
    return [...earlier]
  }

  if (!earlier.length && later.length === 1) {
    return [{ ...later[0]! }]
  }

  const merged = new Map(earlier.map((file) => [file.path, { ...file }]))

  for (const file of later) {
    const before = merged.get(file.path)

    if (!before) {
      merged.set(file.path, { ...file })

      continue
    }

    merged.set(file.path, {
      path: file.path,
      status: before.status === 'created' ? before.status : file.status,
      ...(before.added === undefined || file.added === undefined
        ? {}
        : {
            added: before.added + file.added,
            removed: (before.removed ?? 0) + (file.removed ?? 0),
          }),
      ...(before.sessionId !== undefined ? { sessionId: before.sessionId } : {}),
      ...(before.seq !== undefined ? { seq: before.seq } : {}),
    })
  }

  return [...merged.values()]
}

/**
 * On screen: the reason dies inside the SDK, except where the request was made — the fetch wrapper
 * kept the status, the body's own sentence and the address under the run's own abort signal.
 */
export const failureOf = (message: string | undefined, signal: AbortSignal): ProviderFailure => {
  const captured = lastProviderFailure(signal)
  const text = message?.trim()

  return {
    ...(captured?.url ? { url: captured.url } : {}),
    ...(captured?.status !== undefined ? { status: captured.status } : {}),
    ...(captured?.statusText ? { statusText: captured.statusText } : {}),
    ...(captured?.detail ? { detail: captured.detail } : {}),
    ...(text ? { message: text } : {}),
  }
}

const keepThinking = (block: AssistantMessage['content'][number]) =>
  block.type === 'thinking' && Boolean(block.thinkingSignature)

/** Thinking without a signature cannot be carried back to a provider, so it never leaves the row. */
export const forModel = (message: AssistantMessage): AssistantMessage =>
  message.content.some((block) => block.type === 'thinking' && !keepThinking(block))
    ? {
        ...message,
        content: message.content.filter(
          (block) => block.type !== 'thinking' || keepThinking(block),
        ),
      }
    : message

export type FinishTurnInput = {
  session: ChatSession
  runId: string
  run: ChatRun
  signal: AbortSignal
  providerId: string
  final: AssistantMessage | undefined
  /** `final` was already written into `sent` at a round boundary, so it is not added again. */
  finalRecorded: boolean
  reply: ReplyWriter
  closed: readonly ChatPart[]
  sent: TranscriptEntry[]
  earlierTranscript: string | null
  turn: Parameters<typeof commitTurn>[0]
  durationMs: number
  ttftMs: number | undefined
  measuredFinal: AssistantMessage | undefined
  totals: {
    input: number
    cacheRead: number
    cacheWrite: number
    output: number
    imageOutput?: number
    requests: ChatUsageRequest[]
  }
  fixedPromptTokens: PromptSizes | undefined
  requests: number
  detail: string | undefined
  limitStop: string | undefined
  terminatedByTool?: boolean
  droppedImages: number
  hookCtx: () => DispatchContext
  isViewed: () => boolean
  takeChildChanges?: () => readonly ChatFileChange[]
  settle: (
    session: ChatSession,
    run: ChatRun,
    outcome: 'done' | 'error' | 'aborted',
    error?: string,
  ) => void
}

export type FinishTurnResult = {
  outcome: 'done' | 'error' | 'aborted'
  error: string | undefined
  content: string
}

export const finishTurn = async (input: FinishTurnInput): Promise<FinishTurnResult> => {
  const { session, runId, run, signal, final, reply } = input

  // The answer itself was never put back on a request — the loop ends before it would be — but the row
  // has to carry it: the next turn reads the whole reply back from the row.
  if (final && !input.finalRecorded) {
    input.sent.push({ message: forModel(final) })
  }

  // A call the run never answered is stored with the placeholder its card shows: a request must never
  // end on a tool call that nothing follows.
  for (const part of input.closed) {
    if (part.type !== 'tool' || input.sent.some((entry) => isResultFor(entry.message, part.id))) {
      continue
    }

    input.sent.push({
      message: {
        role: 'toolResult',
        toolCallId: part.id,
        toolName: part.name,
        content: [{ type: 'text', text: toolResultText(part.name, part.output ?? '') }],
        isError: part.isError === true,
        timestamp: Date.now(),
      },
    })
  }

  const wasAborted = signal.aborted || final?.stopReason === 'aborted'
  let error: string | undefined

  // A stopped run reports no error: the outcome records the stop
  if (!wasAborted) {
    // The sentence does not say which provider or model produced it, and the log outlives the window
    const from = { provider: input.providerId, model: session.model.modelId }

    if (final?.stopReason === 'error') {
      const failure = failureOf(final.errorMessage ?? input.detail, signal)
      logError('chat', 'the provider reported a failed request', { ...from, detail: failure })
      error = providerFailureText(failure)
    } else if (input.limitStop) {
      error = input.limitStop
    } else if (!final && !input.terminatedByTool) {
      const failure = failureOf(input.detail, signal)
      logError('chat', 'the run ended without a result', { ...from, detail: failure })
      error = providerFailureText(failure)
    }
  }

  // Adapters that emit no deltas still put their text in the final message. A continued reply already
  // has a text part, so its output is appended there; one ending in a tool block gets its own part.
  const content = reply.text() || (final ? contentText(final.content) : '')

  if (content && !reply.text()) {
    reply.commit(withTextDelta(reply.parts(), content))
  }

  // A picture the run had to drop leaves a line behind: the reply would otherwise look complete
  if (input.droppedImages) {
    logWarn('chat', `dropped ${input.droppedImages} picture(s) over the per-reply budget`)

    const folded = withNewPart(reply.parts(), (partId) => ({
      id: partId,
      type: 'notice',
      code: 'imageOmitted',
      count: input.droppedImages,
    }))

    reply.setParts(folded.parts)
  }

  for (const part of reply.parts()) {
    if (part.type !== 'text') {
      continue
    }

    try {
      await dispatch(
        'MessageDisplay',
        { hook_event_name: 'MessageDisplay', message: part.text, part_id: part.id },
        input.hookCtx(),
      )
    } catch (hookError) {
      logError('hooks', 'MessageDisplay hook dispatch failed', hookError)
    }
  }

  const usage = replyUsageOf({
    measured: input.measuredFinal,
    totals: input.totals,
    fixed: input.fixedPromptTokens,
    requests: input.requests,
    earlier: run.resumeUsage,
  })

  let outcome: 'aborted' | 'error' | 'done' = 'done'

  if (wasAborted) {
    outcome = 'aborted'
  } else if (error) {
    outcome = 'error'
  }

  // A reply that stopped at the model's output limit is unfinished even though the run ended normally
  const truncated = !wasAborted && final?.stopReason === 'length'

  if (outcome === 'error') {
    emitHookEvent(
      'StopFailure',
      { hook_event_name: 'StopFailure', error_type: 'request_error', message: error ?? '' },
      input.hookCtx(),
    )
  }

  try {
    // One transaction: the reply, the closed lease and the read mark land together
    finishRun({
      runId,
      owner: instanceId(),
      parts: reply.parts(),
      transcript: appendedTranscript(input.earlierTranscript, input.sent),
      outcome,
      ...(truncated ? { truncated: true } : {}),
      // Focus is not part of the test: a covered window is still showing the reply
      read: input.isViewed(),
      ...(error ? { error } : {}),
      ...(usage ? { usage } : {}),
      durationMs: input.durationMs,
      ...(typeof input.ttftMs === 'number' ? { ttftMs: input.ttftMs } : {}),
    })
    // The reply row carries the reason, so the state does not repeat it as a banner over the page
    error = undefined
  } catch (writeError) {
    // The run itself may have been fine: what failed is the write, and saying "request failed" would
    // blame the provider for a full disk.
    logError('chat', 'failed to store the finished reply', writeError)
    error = new AppError('chat.replyNotSaved', undefined, {
      detail: redactSecrets(messageOf(writeError)),
    }).message
  }

  // Outside the transaction: a failed checkpoint must not fail the turn
  let directChanged: ChatFileChange[] = []

  try {
    directChanged = await commitTurn(input.turn, checkpointWindow)
  } catch (checkpointError) {
    logError('chat', 'failed to store the checkpoint', checkpointError)
  }

  const childChanged = input.takeChildChanges?.() ?? []
  const changed = mergeChanges(directChanged, childChanged)

  // The next reader should not reconstruct this from the tool calls. Stored as a part of the reply,
  // written after it ended.
  if (changed.length > 0) {
    const earlier = reply.parts().find((part) => part.type === 'changes')
    const files = mergeChanges(earlier?.type === 'changes' ? earlier.files : [], changed)

    reply.setParts([
      ...reply.parts().filter((part) => part.type !== 'changes'),
      {
        id: 'changes',
        type: 'changes',
        // A continued turn answers the same prompt, so it keeps the snapshot the first half used
        seq: earlier?.type === 'changes' ? earlier.seq : (input.turn?.seq ?? 0),
        files,
      },
    ])

    try {
      saveReplyParts(runId, reply.parts())
    } catch (writeError) {
      logError('chat', 'failed to store the files this turn changed', writeError)
    }
  }

  // The renderer renders what is stored, so the state is re-read rather than patched together
  const settledOutcome: 'done' | 'error' | 'aborted' = error ? 'error' : outcome

  input.settle(readChatSession(session.id) ?? session, run, settledOutcome, error)

  return { outcome, error, content }
}
