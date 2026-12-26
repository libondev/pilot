import type { ContextBudget } from '../../shared/chat/chat-budget.js'
import type {
  ChatCompactionSegment,
  ChatContextCompaction,
  ChatMessage,
  ChatPicture,
  ChatSession,
  ChatUsageRequest,
} from '../../shared/chat/chat.js'
import type { SummaryMode } from '../../shared/chat/compaction-chain.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { TranscriptReadOptions } from './chat-transcript.js'
import type {
  Api,
  AssistantMessage,
  Context,
  Message,
  Model,
  Models,
  Tool,
  Usage,
  UserMessage,
} from '@earendil-works/pi-ai'
import { contentText, isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai'
import {
  estimateContextTokens,
  estimateMessageTokens,
  estimateTextTokens,
} from '@earendil-works/pi-ai/utils/estimate'
import { updateSessionCompaction } from '../../shared/chat/chat-compaction-store.js'
import { outputImagePartsOf } from '../../shared/chat/chat.js'
import { chainAfter, summaryMessage, summaryPlanOf } from '../../shared/chat/compaction-chain.js'
import { messageOf } from '../../shared/core/guards.js'
import { defaultModelInput } from '../../shared/providers/model-provider-schema.js'
import {
  lowestThinkingRequest,
  modelRetryOptions,
  providerHeaderOverride,
} from '../../shared/providers/model-runtime.js'
import {
  declaredToolsOf,
  messagesOfTranscript,
  promptMessageOf,
  replyFallbackOf,
  transcriptsOf,
} from './chat-transcript.js'
import { usageRequestOf } from './chat-usage.js'
import { logError, logInfo } from './log.js'
import { providerFetch } from './provider-fetch.js'

/**
 * The stored conversation as the context a request sends, plus the one thing that replaces its oldest
 * part with a summary. A compaction point is a seq on the session, so the renderer keeps the full
 * history while the model sees the summary. No Electron import: the pieces stay pure.
 */

// --- replay --------------------------------------------------------------------------------------

const zeroCost = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 })

/** Never sent, so every count is zero and the estimate keeps the newest real request as its anchor. */
const zeroUsage = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: zeroCost(),
})

/**
 * What a conversation sends, read back from the messages each row stored. Nothing turns parts into
 * messages: rounds, continue turns and tool batches are written to `messages.transcript` when sent, so
 * a replay cannot reconstruct them differently. A reply whose run died before writing one falls back
 * to its plain text.
 */

const readOptionsOf = (
  _provider: ModelProvider,
  options: { images: boolean; pruneBefore: number },
): TranscriptReadOptions => ({
  images: options.images,
  pruneBefore: options.pruneBefore,
})

type ToolEvent = { seq: number; tool: Tool }

type Replay = {
  messages: Message[]
  /** Estimated tokens each stored message contributes, keyed by its seq. */
  tokensBySeq: Map<number, number>
  /** Tool declarations carried by stored transcript events, in seq order. */
  toolEvents: ToolEvent[]
}

/** Messages in a seq range, plus each stored message's share of the estimate: a cut needs no replay. */
const transcriptFrom = (
  session: ChatSession,
  provider: ModelProvider,
  fromSeq: number,
  toSeq: number,
  options: { images: boolean; pruneBefore: number },
): Replay => {
  const messages: Message[] = []
  const tokensBySeq = new Map<number, number>()
  const toolEvents: ToolEvent[] = []
  const stored = transcriptsOf(session.id)
  const read = readOptionsOf(provider, options)
  // The reply that just ended, whose pictures the prompt after it sends back
  let returned: { messageId: string; parts: readonly ChatPicture[] } | undefined

  for (const message of session.messages) {
    if (message.seq <= fromSeq || message.seq > toSeq) {
      continue
    }

    const sent = messagesOfTranscript(stored.get(message.id) ?? null, message, read)
    let replayed: Message[]

    if (sent.length) {
      replayed = sent
    } else if (message.role === 'user') {
      replayed = [
        promptMessageOf(message, {
          images: options.images,
          ...(returned ? { leading: returned } : {}),
        }).message,
      ]
    } else {
      replayed = replyFallbackOf(message, provider, session.model.modelId)
    }

    for (const entry of replayed) {
      if (entry.role === 'system' && entry.toolsAdded) {
        for (const tool of entry.toolsAdded) {
          toolEvents.push({ seq: message.seq, tool })
        }
      }
    }

    returned =
      message.role === 'assistant'
        ? { messageId: message.id, parts: outputImagePartsOf(message) }
        : undefined

    tokensBySeq.set(
      message.seq,
      replayed.reduce((total, entry) => total + estimateMessageTokens(entry), 0),
    )
    messages.push(...replayed)
  }

  return { messages, tokensBySeq, toolEvents }
}

/**
 * Two user messages in a row read to the model like one was never seen. Claude Code writes the same
 * sentinel; text and timestamp are deterministic, so the prefix stays cacheable.
 */
const interruptedSentinel = '[Request interrupted by the user before any answer]'

const repairUnansweredPrompts = (
  messages: Message[],
  provider: ModelProvider,
  modelId: string,
): Message[] => {
  const repaired: Message[] = []
  // A tool declaration is a system message; it neither answers a prompt nor stands in for one
  let previous: Message | undefined

  for (const message of messages) {
    if (message.role === 'user' && previous?.role === 'user') {
      repaired.push({
        role: 'assistant',
        content: [{ type: 'text', text: interruptedSentinel }],
        api: provider.protocol as Api,
        provider: provider.id,
        model: modelId,
        usage: zeroUsage(),
        stopReason: 'stop',
        timestamp: previous.timestamp,
      })
    }

    repaired.push(message)

    if (message.role !== 'system') {
      previous = message
    }
  }

  return repaired
}

/** An undeclared modality keeps the permissive default the request itself is built from. */
export const modelReadsImages = (provider: ModelProvider, modelId: string) => {
  const declared = provider.models.find((entry) => entry.id === modelId)?.modalities?.input

  return (declared?.length ? declared : defaultModelInput).includes('image')
}

/** The declarations the newest segment folded history left in force. */
const boundaryToolsOf = (compaction: ChatContextCompaction | undefined): readonly Tool[] =>
  compaction?.segments.at(-1)?.tools ?? []

/**
 * A compaction boundary re-declares the tools the summarized messages had loaded: the cut replaced
 * the messages that carried them, not the machine state they left behind. The timestamp comes from
 * the stored chain, so the bytes stay identical between turns.
 */
const boundaryToolsMessage = (tools: readonly Tool[], timestamp: number): Message[] =>
  tools.length ? [{ role: 'system', content: '', toolsAdded: [...tools], timestamp }] : []

/** The effective declarations after applying the loaded events up to `upToSeq`. */
const toolsAt = (base: readonly Tool[], events: readonly ToolEvent[], upToSeq: number): Tool[] => {
  const tools = new Map<string, Tool>(base.map((tool) => [tool.name, tool]))

  for (const event of events) {
    if (event.seq <= upToSeq) {
      tools.set(event.tool.name, event.tool)
    }
  }

  return [...tools.values()]
}

const toolsMessageTokens = (tools: readonly Tool[]) =>
  tools.length
    ? estimateMessageTokens({
        role: 'system',
        content: '',
        toolsAdded: [...tools],
        timestamp: 0,
      })
    : 0

/**
 * `pruneBefore` is the stored prune boundary: everything at or below it replays its tool output as a
 * placeholder. Passing the stored value keeps a long conversation's prompt byte-identical per turn.
 */
export const contextMessages = (
  session: ChatSession,
  provider: ModelProvider,
  upToSeq = Number.POSITIVE_INFINITY,
  pruneBefore = 0,
): Message[] => {
  const compaction = session.compaction
  const replay = transcriptFrom(session, provider, compaction?.compactedSeq ?? 0, upToSeq, {
    images: modelReadsImages(provider, session.model.modelId),
    pruneBefore,
  })
  const messages = repairUnansweredPrompts(replay.messages, provider, session.model.modelId)

  if (!compaction) {
    return messages
  }

  return [
    summaryMessage(compaction),
    ...boundaryToolsMessage(boundaryToolsOf(compaction), Date.parse(compaction.compactedAt) || 0),
    ...messages,
  ]
}

/** The positional system message carrying what changed in the system prompt since it was built. */
export const promptUpdateMessage = (text: string): Message => ({
  role: 'system',
  content: text,
  timestamp: Date.now(),
})

export type FixedTokens = {
  systemPrompt: number
  tools: number
}

/**
 * The newest usage block that still describes the current prefix, plus what came after it — pi's
 * estimator. The anchor's input already included the system prompt and declarations, so the fixed
 * prefix is only added when no usage can vouch for it.
 */
export const estimateContextTokensFromAnchor = (
  messages: readonly Message[],
  fixed: FixedTokens,
): number => {
  const estimate = estimateContextTokens(messages)

  return estimate.lastUsageIndex === null
    ? fixed.systemPrompt + fixed.tools + estimate.tokens
    : estimate.tokens
}

// --- cut -----------------------------------------------------------------------------------------

type CutPlan = {
  /** Last seq the summary would cover. */
  cutSeq: number
  /** Estimated context right after the cut, with the summary chain standing in for it. */
  estimateAfter: number
  /** What that chain will cost: the segments that stay, plus the new one. */
  summaryTokens: number
}

type CutInput = {
  messages: readonly ChatMessage[]
  tokensBySeq: ReadonlyMap<number, number>
  /** The current compaction point, 0 when there is none. */
  compactedSeq: number
  fixed: FixedTokens
  budget: ContextBudget
  /** What the summaries will cost after the cut: the chain that stays, plus the new segment. */
  summaryTokens: number
  /** Token cost of the tool declarations a compaction boundary at `cutSeq` would carry. */
  snapshotTokensAt: (cutSeq: number) => number
  estimateBefore: number
}

/** A turn starts at a user message, so a cut between turns never splits a call from its result. */
const turnStarts = (messages: readonly ChatMessage[]) => {
  const starts: number[] = []

  messages.forEach((message, index) => {
    if (message.role === 'user' || index === 0) {
      starts.push(index)
    }
  })

  return starts
}

const isCompleteReply = (message: ChatMessage) =>
  message.role === 'assistant' && !message.error && !message.interrupted && Boolean(message.content)

const retainedTokens = (
  messages: readonly ChatMessage[],
  tokensBySeq: ReadonlyMap<number, number>,
  fromIndex: number,
) => {
  let total = 0

  for (let index = fromIndex; index < messages.length; index += 1) {
    total += tokensBySeq.get(messages[index].seq) ?? 0
  }

  return total
}

/** The context a summary leaves behind: fixed prefix, summary, boundary tools, retained messages. */
const afterCutTokens = (
  fixed: FixedTokens,
  summaryTokens: number,
  snapshotTokens: number,
  retained: number,
) => fixed.systemPrompt + fixed.tools + summaryTokens + snapshotTokens + retained

/**
 * Where to cut, in whole stored messages. The current turn and the newest finished turn are always
 * kept; older turns while the target still holds, since every kept message is one the summary does
 * not carry.
 *
 * Null means nothing worth cutting: no finished turn, nothing above the current point, or a cut that
 * would not pay for itself.
 */
const planCut = (input: CutInput): CutPlan | null => {
  const {
    messages,
    tokensBySeq,
    compactedSeq,
    fixed,
    budget,
    summaryTokens,
    snapshotTokensAt,
    estimateBefore,
  } = input
  const starts = turnStarts(messages)
  const price = (fromIndex: number) => {
    const cutSeq = messages[fromIndex - 1].seq

    return afterCutTokens(
      fixed,
      summaryTokens,
      snapshotTokensAt(cutSeq),
      retainedTokens(messages, tokensBySeq, fromIndex),
    )
  }

  // The newest turn with a complete reply; a pending prompt of a just-started run sits after it, so
  // the same cut keeps that too
  let keepIndex = -1

  for (let index = starts.length - 1; index >= 0; index -= 1) {
    const start = starts[index]
    const end = starts[index + 1] ?? messages.length

    if (messages.slice(start, end).some(isCompleteReply)) {
      keepIndex = index
      break
    }
  }

  if (keepIndex <= 0) {
    return null
  }

  let keepFrom = starts[keepIndex]
  let cutSeq = messages[keepFrom - 1].seq

  if (cutSeq <= compactedSeq) {
    return null
  }

  // Extend the kept part one turn at a time while it stays inside the target; both limits only get
  // worse further back, so the first turn that does not fit ends the search
  for (let index = keepIndex - 1; index > 0; index -= 1) {
    const start = starts[index]

    if (messages[start - 1].seq <= compactedSeq || price(start) > budget.target) {
      break
    }

    keepFrom = start
    cutSeq = messages[start - 1].seq
  }

  const estimateAfter = price(keepFrom)

  // Keeping the newest turn alone can already be over target; that is accepted rather than splitting a
  // run, but a cut that saves next to nothing is not worth asking for a summary
  if (estimateBefore - estimateAfter < budget.minReduction) {
    return null
  }

  return { cutSeq, estimateAfter, summaryTokens }
}

/** The context size after a real summary replaced the cut range, measured without an anchor. */
const estimateAfterCompaction = (
  tokensBySeq: ReadonlyMap<number, number>,
  messages: readonly ChatMessage[],
  compaction: ChatContextCompaction,
  fixed: FixedTokens,
  snapshotTokens: number,
) => {
  let retained = 0

  for (const message of messages) {
    if (message.seq > compaction.compactedSeq) {
      retained += tokensBySeq.get(message.seq) ?? 0
    }
  }

  return afterCutTokens(
    fixed,
    estimateMessageTokens(summaryMessage(compaction)),
    snapshotTokens,
    retained,
  )
}

// --- summary -------------------------------------------------------------------------------------

const replyOnly =
  'Do not continue the conversation, do not answer anything in it, and do not call a tool: reply with the summary only.'

/**
 * The opening says which range to fold. With a chain, the stored summaries are already folded and are
 * left alone: the model reads them only because they are part of the prompt the conversation sends.
 */
const summaryOpening = (mode: SummaryMode, again: boolean) => {
  if (mode === 'fold') {
    return [
      'Everything above is conversation history that has to be folded into one summary. The history already starts with earlier summaries: merge them with the newer messages into a single one, and do not repeat or quote them as sections of their own.',
      replyOnly,
    ]
  }

  if (again) {
    return [
      'The messages above, after the last <summary> block, have to be folded into one summary. The blocks themselves are already folded and are kept exactly as they are: do not repeat, shorten, quote or merge them.',
      replyOnly,
    ]
  }

  return [
    'Everything above is conversation history that has to be folded into one summary.',
    replyOnly,
  ]
}

const summaryInstruction = (
  session: ChatSession,
  summaryBudget: number,
  strict: boolean,
  mode: SummaryMode,
) => {
  // The plan is an input to the summary, not part of it: a todo update must not change the summary
  const plan = session.todos.length
    ? [
        'The plan as it stands right now, from the tool that maintains it:',
        ...session.todos.map((todo) => `- [${todo.status}] ${todo.label}`),
      ].join('\n')
    : ''

  return [
    ...summaryOpening(mode, session.compaction !== undefined),
    ...(strict
      ? [
          'The tool declarations above are there only to keep this request identical to the conversation. Calling any tool is forbidden; its result would be discarded.',
        ]
      : []),
    'Keep: what the user is trying to do, their constraints and stated preferences; decisions already made and why; what is finished, what is still open and the next step; files, symbols and configuration that were changed; conclusions of tool calls that matter later; test and build results including failures; paths, URLs and identifiers needed later; unresolved problems.',
    'Drop: repeated chatter, file contents and command output that can be read again, tool schemas and search results, abandoned attempts, secrets and tokens.',
    plan,
    `Write short Markdown sections with those headings, in about ${summaryBudget} tokens or less.`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** A model that echoes the wrapper itself would otherwise nest it inside the one we add. */
const unwrapSummary = (text: string) => {
  const trimmed = text.trim()
  const match = /^<summary>([\s\S]*)<\/summary>$/.exec(trimmed)

  return (match ? match[1] : trimmed).trim()
}

const hasToolCall = (message: AssistantMessage) =>
  message.content.some((block) => block.type === 'toolCall')

type CompactionFailure = 'aborted' | 'error' | 'length' | 'empty' | 'toolCall' | 'overflow'

type SummaryRun =
  | {
      text: string
      usage: Usage | undefined
      attempts: number
      cutSeq: number
      /** Declarations in force at `cutSeq`, kept so a later replay still sees them. */
      tools: Tool[]
      /** Every attempt's billed request, including retries that did not produce the summary. */
      requests: ChatUsageRequest[]
    }
  | { failed: CompactionFailure; detail?: string; requests: ChatUsageRequest[] }

type SummaryAttempt =
  | AssistantMessage
  | { failed: CompactionFailure; detail?: string; usage?: Usage }

/** One summary request: the run's own prefix up to `cutSeq`, plus an instruction as the last message. */
const requestSummary = async (
  input: CompactionInput,
  messages: readonly Message[],
  strict: boolean,
  mode: SummaryMode,
): Promise<SummaryAttempt> => {
  const instruction: UserMessage = {
    role: 'user',
    content: summaryInstruction(input.session, input.budget.summaryBudget, strict, mode),
    timestamp: Date.now(),
  }
  const context: Context = {
    systemPrompt: input.systemPrompt,
    messages: [...messages, instruction],
    // Declarations stay even on a retry: removing them would drop the cached tools prefix
    ...(input.tools?.length ? { tools: input.tools } : {}),
  }
  let final: AssistantMessage | undefined

  const { model: requestModel, reasoning } = lowestThinkingRequest(input.model)

  try {
    const stream = input.models.streamSimple(requestModel, context, {
      signal: input.signal,
      sessionId: input.session.id,
      fetch: providerFetch,
      ...modelRetryOptions,
      // Without an explicit cap a long summary is cut at the model default and lands in `length`
      maxTokens: Math.min(input.budget.summaryBudget, input.model.maxTokens),
      ...(reasoning ? { reasoning } : {}),
      ...providerHeaderOverride(input.provider.headers),
    })

    for await (const event of stream) {
      if (event.type === 'done') {
        final = event.message
      } else if (event.type === 'error') {
        final = event.error
      }
    }

    if (!final) {
      final = await stream.result()
    }
  } catch (error) {
    // A missing key throws here, before any provider is reached
    return input.signal.aborted
      ? { failed: 'aborted' }
      : { failed: 'error', detail: messageOf(error) }
  }

  if (input.signal.aborted || final.stopReason === 'aborted') {
    return { failed: 'aborted', usage: final.usage }
  }

  // Checked before the error stop: most providers report an overflow as one
  if (isContextOverflow(final, input.budget.contextWindow)) {
    return { failed: 'overflow', usage: final.usage }
  }

  if (final.stopReason === 'error') {
    return { failed: 'error', detail: final.errorMessage, usage: final.usage }
  }

  if (final.stopReason === 'length' || isRecoverableLength(final, input.model.maxTokens)) {
    return { failed: 'length', usage: final.usage }
  }

  if (hasToolCall(final)) {
    return { failed: 'toolCall', usage: final.usage }
  }

  return final
}

/**
 * A summary request is a byte-for-byte prefix of the request the conversation sends anyway, so only the
 * last instruction is new and everything before it comes from the provider's cache.
 */
const runSummary = async (
  input: CompactionInput,
  plan: CutPlan,
  mode: SummaryMode,
): Promise<SummaryRun> => {
  const { session, provider } = input
  const from = session.compaction?.compactedSeq ?? 0
  let cutSeq = plan.cutSeq
  let strict = false
  let attempts = 0
  let requested = false
  const requests: ChatUsageRequest[] = []
  const collect = (usage: Usage | undefined) => {
    const request = usage ? usageRequestOf(input.model, usage) : undefined

    if (request) {
      requests.push(request)
    }
  }
  const failed = (failure: {
    failed: CompactionFailure
    detail?: string
    usage?: Usage
  }): SummaryRun => {
    collect(failure.usage)

    return {
      failed: failure.failed,
      ...(failure.detail ? { detail: failure.detail } : {}),
      requests,
    }
  }

  for (;;) {
    // The run's own replay, including repaired prompts, per-turn context and any stored prune boundary
    const messages = contextMessages(session, provider, cutSeq, input.pruneBefore)
    attempts += 1

    const result = await requestSummary(input, messages, strict, mode)

    if (!('failed' in result)) {
      collect(result.usage)
      const text = unwrapSummary(contentText(result.content))

      // The point has to be the range the model actually summarised, which a shortened retry moved
      return text
        ? {
            text,
            usage: result.usage,
            attempts,
            cutSeq,
            tools: declaredToolsOf(messages),
            requests,
          }
        : { failed: 'empty', requests }
    }

    // A stray tool call costs one retry; the prefix, including tool declarations, stays unchanged
    if (result.failed === 'toolCall' && !strict) {
      collect(result.usage)
      strict = true
      continue
    }

    if (result.failed !== 'overflow' || requested) {
      return failed(result)
    }

    // Over budget on the summary itself: swallow half of what this compaction could have covered and
    // try once more, rather than splitting the history into several summaries
    requested = true
    const shorter = from + Math.floor((cutSeq - from) / 2)

    if (shorter <= from || shorter >= cutSeq) {
      return failed(result)
    }

    const shorterReplay = transcriptFrom(session, provider, from, shorter, {
      images: modelReadsImages(provider, session.model.modelId),
      pruneBefore: input.pruneBefore,
    })
    const estimateAfter = afterCutTokens(
      input.fixed,
      plan.summaryTokens,
      toolsMessageTokens(
        toolsAt(boundaryToolsOf(session.compaction), shorterReplay.toolEvents, shorter),
      ),
      [...shorterReplay.tokensBySeq.values()].reduce((total, value) => total + value, 0),
    )

    if (input.estimateBefore - estimateAfter < input.budget.minReduction) {
      return failed(result)
    }

    collect(result.usage)
    cutSeq = shorter
  }
}

// --- entry point ---------------------------------------------------------------------------------

export type CompactionResult =
  | { status: 'compacted'; compaction: ChatContextCompaction; persisted: boolean }
  | { status: 'noop'; reason: 'no-cut' | 'no-reduction' }
  | { status: 'failed'; reason: CompactionFailure; detail?: string }

export type CompactionInput = {
  session: ChatSession
  provider: ModelProvider
  models: Models
  model: Model<Api>
  /** The frozen prompt and declarations this conversation sends. */
  systemPrompt: string
  tools: Context['tools']
  fixed: FixedTokens
  budget: ContextBudget
  signal: AbortSignal
  /** The stored prune boundary so the summary request reuses the conversation's cached prefix. */
  pruneBefore: number
  /** The current estimate, which the cut has to improve on by `budget.minReduction`. */
  estimateBefore: number
  /** Set by the run that compacts before its first request; only changes the log. */
  automatic: boolean
  /** False keeps the summary in memory so a background job can place it at a safe boundary. */
  persist?: boolean
  /** Upper seq bound for a background snapshot so streaming messages are excluded. */
  upToSeq?: number
  /** Reports every summary request the run was billed for, retries and failures included. */
  onUsage?: (requests: readonly ChatUsageRequest[]) => void
}

/**
 * Plans a cut, asks for a summary of exactly that range, checks the result really shrinks the context,
 * and moves the stored point forward.
 *
 * Model-side failures are returned rather than thrown: the caller decides whether that is an error
 * (manual) or a warning followed by the request as it was (automatic).
 */
export const compactContext = async (input: CompactionInput): Promise<CompactionResult> => {
  const { session, provider, budget } = input
  const compaction = session.compaction
  const upToSeq = input.upToSeq ?? Number.POSITIVE_INFINITY
  const scopedMessages =
    input.upToSeq === undefined
      ? session.messages
      : session.messages.filter((message) => message.seq <= upToSeq)
  const replay = transcriptFrom(session, provider, compaction?.compactedSeq ?? 0, upToSeq, {
    images: modelReadsImages(provider, session.model.modelId),
    pruneBefore: input.pruneBefore,
  })

  // What the chain costs today; the new segment is paid on top of it
  const { mode, summaryTokens } = summaryPlanOf(compaction, budget)
  const baseTools = boundaryToolsOf(compaction)
  const snapshotTokensAt = (cutSeq: number) =>
    toolsMessageTokens(toolsAt(baseTools, replay.toolEvents, cutSeq))
  const plan = planCut({
    messages: scopedMessages,
    tokensBySeq: replay.tokensBySeq,
    compactedSeq: compaction?.compactedSeq ?? 0,
    fixed: input.fixed,
    budget,
    summaryTokens,
    snapshotTokensAt,
    estimateBefore: input.estimateBefore,
  })

  if (!plan) {
    return { status: 'noop', reason: 'no-cut' }
  }

  const startedAt = performance.now()
  const summary = await runSummary(input, plan, mode)

  // Every attempt was billed, whether or not its summary was kept
  if (summary.requests.length) {
    input.onUsage?.(summary.requests)
  }

  if ('failed' in summary) {
    logInfo('chat', 'compaction failed', {
      sessionId: session.id,
      manual: !input.automatic,
      reason: summary.failed,
      detail: summary.detail,
      tokensBefore: input.estimateBefore,
      durationMs: Math.round(performance.now() - startedAt),
    })

    return {
      status: 'failed',
      reason: summary.failed,
      ...(summary.detail ? { detail: summary.detail } : {}),
    }
  }

  const segment: ChatCompactionSegment = {
    summary: summary.text,
    coveredSeq: summary.cutSeq,
    createdAt: new Date().toISOString(),
    tools: summary.tools,
  }
  const segments = chainAfter(compaction, segment, mode)

  const next: ChatContextCompaction = {
    segments,
    compactedSeq: segment.coveredSeq,
    compactedAt: segment.createdAt,
    estimatedTokens: 0,
  }
  next.estimatedTokens = estimateAfterCompaction(
    replay.tokensBySeq,
    scopedMessages,
    next,
    input.fixed,
    toolsMessageTokens(summary.tools),
  )

  // Re-measured on the real text: a summary that came back too long must not move the point
  if (input.estimateBefore - next.estimatedTokens < budget.minReduction) {
    return { status: 'noop', reason: 'no-reduction' }
  }

  let persisted = input.persist !== false

  if (persisted) {
    try {
      persisted = updateSessionCompaction(session.id, next)
    } catch (error) {
      // The messages are untouched either way; a run can still use the summary it just received
      persisted = false
      logError('chat', 'failed to store the compaction', error)
    }
  }

  logInfo('chat', 'compaction', {
    sessionId: session.id,
    manual: !input.automatic,
    tokensBefore: input.estimateBefore,
    tokensAfter: next.estimatedTokens,
    summaryTokens: estimateTextTokens(segment.summary),
    segments: segments.length,
    mode,
    cutSeq: next.compactedSeq,
    retained: scopedMessages.filter((message) => message.seq > next.compactedSeq).length,
    summaryInput: summary.usage?.input,
    summaryCacheRead: summary.usage?.cacheRead,
    summaryCacheWrite: summary.usage?.cacheWrite,
    summaryOutput: summary.usage?.output,
    summaryTotal: summary.usage?.totalTokens,
    attempts: summary.attempts,
    durationMs: Math.round(performance.now() - startedAt),
    persisted,
  })

  return { status: 'compacted', compaction: next, persisted }
}
