import type {
  ChatContextCompaction,
  ChatMessage,
  ChatSession,
  ChatUsage,
} from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type {
  Api,
  AssistantMessage,
  Context,
  JsonObject,
  Message,
  Model,
  Models,
  ToolResultMessage,
  Usage,
  UserMessage,
} from '@earendil-works/pi-ai'
import { isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai'
import {
  calculateContextTokens,
  estimateMessageTokens,
  estimateTextTokens,
} from '@earendil-works/pi-ai/utils/estimate'
import { updateSessionCompaction } from '../../shared/chat/chat-store.js'
import { messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'

/**
 * Everything that turns a stored conversation into the context a request sends, and the one thing
 * that replaces its oldest part with a summary. The raw messages are never touched: a compaction
 * point is a seq on the session, so the renderer keeps showing the full history while the model sees
 * the summary and the messages above that seq.
 *
 * No Electron import lives here: the budget, the cut and the request shape stay pure enough to reason
 * about on their own, and the run engine is the only caller that owns any state.
 */

// --- replay --------------------------------------------------------------------------------------

const zeroCost = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 })

/**
 * The usage a replayed turn reports. Real numbers matter even though the request is not billed
 * again: the newest one is the anchor the context estimate is measured from, and a zero would turn
 * every estimate into a text approximation of what the provider already counted exactly.
 */
const replayUsage = (usage: ChatUsage | undefined): Usage => ({
  input: usage?.input ?? 0,
  output: usage?.output ?? 0,
  cacheRead: usage?.cacheRead ?? 0,
  cacheWrite: usage?.cacheWrite ?? 0,
  totalTokens: usage?.totalTokens ?? 0,
  cost: zeroCost(),
})

export const toolResultText = (name: string, output: string) =>
  [`[${name} output]`, output, '[/end of tool output — the user has not sent a new message]'].join(
    '\n',
  )

const toolArguments = (input: string): JsonObject => {
  try {
    const parsed: unknown = JSON.parse(input)

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as JsonObject)
      : {}
  } catch {
    return {}
  }
}

/**
 * One stored message becomes the pi messages of the turn it recorded. An assistant row is a whole
 * run, so a round that called a tool is closed where its call is: the assistant message, then its
 * tool results, then the next round. Gluing every round's text into one assistant message put the
 * answer ahead of the result it answered, and the model went on writing the other side of a
 * conversation that never happened. A call the model made and never got a result for is dropped
 * rather than replayed unanswered.
 *
 * Thinking is dropped: without the provider's signature it is either rejected (Anthropic) or billed
 * again for nothing.
 */
const piMessagesOf = (
  message: ChatMessage,
  provider: ModelProvider,
  modelId: string,
): Message[] => {
  const timestamp = Date.parse(message.createdAt) || Date.now()

  if (message.role === 'user') {
    return [{ role: 'user', content: message.content, timestamp }]
  }

  // A stopped or failed run is still part of what happened: the prompt before it must not sit
  // unanswered, so a reply cut mid-sentence replays as what it was. Only a message with nothing at
  // all — a request that died before producing a byte — has nothing to replay.
  if (!message.content && !message.parts?.length) {
    return []
  }

  const rounds: { content: AssistantMessage['content']; results: ToolResultMessage[] }[] = []
  let content: AssistantMessage['content'] = []
  let results: ToolResultMessage[] = []

  const closeRound = () => {
    rounds.push({ content, results })
    content = []
    results = []
  }

  for (const part of message.parts ?? []) {
    if (part.type === 'text' && part.text) {
      content.push({ type: 'text', text: part.text })
      continue
    }

    if (part.type === 'tool' && part.output !== undefined) {
      content.push({
        type: 'toolCall',
        id: part.id,
        name: part.name,
        arguments: toolArguments(part.input),
      })
      results.push({
        role: 'toolResult',
        toolCallId: part.id,
        toolName: part.name,
        content: [{ type: 'text', text: toolResultText(part.name, part.output) }],
        isError: part.isError === true,
        timestamp,
      })
      closeRound()
    }
  }

  closeRound()

  // Rows written before parts existed hold their reply in `content` alone
  const kept = rounds.filter((round) => round.content.length)

  if (!kept.length && message.content) {
    kept.push({ content: [{ type: 'text', text: message.content }], results: [] })
  }

  if (!kept.length) {
    return []
  }

  const last = kept.length - 1

  return kept.flatMap((round, index) => [
    {
      role: 'assistant' as const,
      content: round.content,
      api: provider.protocol as Api,
      provider: provider.id,
      model: modelId,
      // Only the last round's usage describes the prompt as it stood at the end of the run
      usage: replayUsage(index === last ? message.usage : undefined),
      stopReason: round.results.length ? ('toolUse' as const) : ('stop' as const),
      timestamp,
    },
    ...round.results,
  ])
}

type Replay = {
  messages: Message[]
  /** Estimated tokens each stored message contributes, keyed by its seq. */
  tokensBySeq: Map<number, number>
}

/**
 * The messages in a seq range, plus how much of the estimate each stored message owns. A row's
 * estimate is the sum of the pi messages it becomes, which is what lets a cut be priced without
 * replaying the conversation again.
 */
const replayFrom = (
  session: ChatSession,
  provider: ModelProvider,
  fromSeq: number,
  toSeq = Number.POSITIVE_INFINITY,
): Replay => {
  const messages: Message[] = []
  const tokensBySeq = new Map<number, number>()

  for (const message of session.messages) {
    if (message.seq <= fromSeq || message.seq > toSeq) {
      continue
    }

    const replayed = piMessagesOf(message, provider, session.model.modelId)

    tokensBySeq.set(
      message.seq,
      replayed.reduce((total, entry) => total + estimateMessageTokens(entry), 0),
    )
    messages.push(...replayed)
  }

  return { messages, tokensBySeq }
}

/**
 * The synthetic user message a compaction point becomes. The wrapper is what makes the model read it
 * as history rather than as a request. Its timestamp is the stored compaction time, never
 * `Date.now()`: the bytes of a request have to be identical between turns, and a usage anchor older
 * than this prefix stops counting as an anchor in the estimate below.
 */
const summaryMessage = (compaction: ChatContextCompaction): UserMessage => ({
  role: 'user',
  content: `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${compaction.summary}\n</summary>`,
  timestamp: Date.parse(compaction.compactedAt) || 0,
})

/**
 * A prompt whose run was stopped before producing a byte has no reply to replay, and two user
 * messages in a row read to the model like one was never seen — one model answered a "重试" that
 * had a question sitting unanswered ahead of it. Claude Code writes the same sentinel into its
 * transcript. The text and timestamp are deterministic, so the prefix stays cacheable.
 */
const interruptedSentinel = '[Request interrupted by the user before any answer]'

const repairUnansweredPrompts = (
  messages: Message[],
  provider: ModelProvider,
  modelId: string,
): Message[] => {
  const repaired: Message[] = []

  for (const message of messages) {
    const previous = repaired.at(-1)

    if (message.role === 'user' && previous?.role === 'user') {
      repaired.push({
        role: 'assistant',
        content: [{ type: 'text', text: interruptedSentinel }],
        api: provider.protocol as Api,
        provider: provider.id,
        model: modelId,
        usage: replayUsage(undefined),
        stopReason: 'stop',
        timestamp: previous.timestamp,
      })
    }

    repaired.push(message)
  }

  return repaired
}

/** The messages a request sends: the compaction summary, then everything above its seq. */
export const contextMessages = (session: ChatSession, provider: ModelProvider): Message[] => {
  const compaction = session.compaction
  const replay = replayFrom(session, provider, compaction?.compactedSeq ?? 0)
  const messages = repairUnansweredPrompts(replay.messages, provider, session.model.modelId)

  return compaction ? [summaryMessage(compaction), ...messages] : messages
}

// --- tool output pruning -------------------------------------------------------------------------

/** Outputs shorter than this are not worth a placeholder: the call and its arguments cost more. */
const pruneMinChars = 500

/** How many of the newest turns keep their tool output in full. */
const keepToolTurns = 2

const prunedPlaceholder =
  '[tool output omitted to save context — call the tool again if you need it]'

export type PrunedContext = {
  messages: Message[]
  /** What the placeholders took out, by the same estimate the budget uses. */
  saved: number
}

/**
 * Replaces the output of tool results from turns older than `keepToolTurns` with a placeholder. The
 * calls stay, so the transcript keeps its shape and the model still knows what it ran; only the bulk
 * goes. Deterministic for a given history, so a provider's cached prefix changes at most once per
 * turn, when a result crosses the window.
 */
export const pruneToolResults = (
  messages: readonly Message[],
  keepTurns = keepToolTurns,
): PrunedContext => {
  const starts = messages.flatMap((message, index) => (message.role === 'user' ? [index] : []))
  const from = starts.length > keepTurns ? starts[starts.length - keepTurns] : 0
  let saved = 0

  const next = messages.map((message, index) => {
    if (index >= from || message.role !== 'toolResult') {
      return message
    }

    const text = message.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')

    if (text.length < pruneMinChars) {
      return message
    }

    const pruned: Message = {
      ...message,
      content: [{ type: 'text', text: prunedPlaceholder }],
    }
    saved += estimateMessageTokens(message) - estimateMessageTokens(pruned)

    return pruned
  })

  return { messages: next, saved }
}

export type FixedTokens = {
  systemPrompt: number
  tools: number
}

/**
 * The prompt-cache-friendly estimate: the newest usage block that still describes the current
 * prefix, plus whatever came after it.
 *
 * pi's `estimateContextTokens()` cannot be used as it stands. A run is replayed as one assistant
 * message followed by every tool result of that run, so its own usage — measured on the last request
 * of the run, when those results were already in the prompt — would be counted twice.
 *
 * A tool declaration loaded after the anchor is not added either: the anchor measured the set it was
 * sent with, and the difference is usually a few hundred tokens.
 */
export const estimateContextTokensFromAnchor = (
  messages: readonly Message[],
  fixed: FixedTokens,
): number => {
  let anchorIndex = -1
  let latestPrefixTimestamp = Number.NEGATIVE_INFINITY

  for (const [index, message] of messages.entries()) {
    if (
      message.role === 'assistant' &&
      // A newer prefix message — the compaction summary, say — invalidates an older measurement
      message.timestamp >= latestPrefixTimestamp &&
      message.stopReason !== 'aborted' &&
      message.stopReason !== 'error' &&
      calculateContextTokens(message.usage) > 0
    ) {
      anchorIndex = index
    }

    latestPrefixTimestamp = Math.max(latestPrefixTimestamp, message.timestamp)
  }

  if (anchorIndex < 0) {
    return (
      fixed.systemPrompt +
      fixed.tools +
      messages.reduce((total, message) => total + estimateMessageTokens(message), 0)
    )
  }

  const anchor = messages[anchorIndex] as AssistantMessage
  let tokens = calculateContextTokens(anchor.usage)
  const called = new Set(
    anchor.content.flatMap((block) => (block.type === 'toolCall' ? [block.id] : [])),
  )

  for (let index = anchorIndex + 1; index < messages.length; index += 1) {
    const message = messages[index]

    // What the anchor's own run produced is already inside the number it reported
    if (message.role === 'toolResult' && called.has(message.toolCallId)) {
      continue
    }

    tokens += estimateMessageTokens(message)
  }

  return tokens
}

// --- budget and cut ------------------------------------------------------------------------------

type ContextBudget = {
  contextWindow: number
  maxTokens: number
  inputBudget: number
  summaryBudget: number
  /** Estimated input at which a run compacts before its first request. */
  trigger: number
  /** What the fixed prefix, the summary and the retained messages may add up to after a cut. */
  target: number
  /** A cut that does not lower the estimate this much is not worth a summary request. */
  minReduction: number
}

export const budgetOf = (contextWindow: number, maxTokens: number): ContextBudget => {
  const reserve = Math.max(1024, Math.round(contextWindow * 0.03))
  const inputBudget = Math.max(0, contextWindow - maxTokens - reserve)

  return {
    contextWindow,
    maxTokens,
    inputBudget,
    summaryBudget: Math.max(1024, Math.round(inputBudget * 0.05)),
    trigger: Math.round(inputBudget * 0.8),
    target: Math.round(inputBudget * 0.6),
    minReduction: Math.round(inputBudget * 0.1),
  }
}

type CutPlan = {
  /** Last seq the summary would cover. */
  cutSeq: number
  /** Estimated context right after the cut, with `summaryBudget` standing in for the summary. */
  estimateAfter: number
}

type CutInput = {
  messages: readonly ChatMessage[]
  tokensBySeq: ReadonlyMap<number, number>
  /** The current compaction point, 0 when there is none. */
  compactedSeq: number
  fixed: FixedTokens
  budget: ContextBudget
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

/**
 * Where to cut, in whole stored messages. The current turn and the newest finished turn are always
 * kept; older turns are kept as well for as long as the target still holds, because every kept
 * message is one the summary does not have to carry.
 *
 * Null means there is nothing worth cutting: no finished turn, nothing above the current point, or
 * a cut that would not lower the estimate enough to pay for itself.
 */
const planCut = (input: CutInput): CutPlan | null => {
  const { messages, tokensBySeq, compactedSeq, fixed, budget, estimateBefore } = input
  const starts = turnStarts(messages)
  const price = (fromIndex: number) =>
    fixed.systemPrompt +
    fixed.tools +
    budget.summaryBudget +
    retainedTokens(messages, tokensBySeq, fromIndex)

  // The newest turn that already has a complete reply. The pending user message of a run that just
  // started sits after it, so the same cut keeps that too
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

  // Extend the kept part one turn at a time while it stays inside the target. Both limits only get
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

  // Keeping the newest turn alone can already be over target; that is accepted rather than splitting
  // a run, but a cut that saves next to nothing is not worth asking the model for a summary
  if (estimateBefore - estimateAfter < budget.minReduction) {
    return null
  }

  return { cutSeq, estimateAfter }
}

/** The context size after a real summary replaced the cut range, measured without an anchor. */
const estimateAfterCompaction = (
  tokensBySeq: ReadonlyMap<number, number>,
  messages: readonly ChatMessage[],
  compaction: ChatContextCompaction,
  fixed: FixedTokens,
) => {
  let retained = 0

  for (const message of messages) {
    if (message.seq > compaction.compactedSeq) {
      retained += tokensBySeq.get(message.seq) ?? 0
    }
  }

  return (
    fixed.systemPrompt + fixed.tools + estimateMessageTokens(summaryMessage(compaction)) + retained
  )
}

// --- summary -------------------------------------------------------------------------------------

const summaryInstruction = (session: ChatSession, summaryBudget: number) => {
  // The plan is an input to the summary, not part of it: what the assistant writes into the summary is
  // what survives, so the summary does not change on every todo update
  const plan = session.todos.length
    ? [
        'The plan as it stands right now, from the tool that maintains it:',
        ...session.todos.map((todo) => `- [${todo.status}] ${todo.content}`),
      ].join('\n')
    : ''

  return [
    'Everything above is conversation history that has to be folded into one summary. Do not continue the conversation, do not answer anything in it, and do not call a tool: reply with the summary only.',
    session.compaction
      ? 'The history above already starts with the previous version of this same summary. Merge it with the newer messages into a single summary; do not repeat it or quote it as a section of its own.'
      : '',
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

/** The visible text of a reply, without its thinking or tool blocks. */
export const textOf = (message: AssistantMessage) => {
  let text = ''

  for (const block of message.content) {
    if (block.type === 'text') {
      text += block.text
    }
  }

  return text
}

type CompactionFailure = 'aborted' | 'error' | 'length' | 'empty' | 'toolCall' | 'overflow'

type SummaryRun =
  | { text: string; usage: Usage | undefined; attempts: number; cutSeq: number }
  | { failed: CompactionFailure; detail?: string }

/** One summary request: the prefix up to `cutSeq`, an instruction, and no tool execution. */
const requestSummary = async (
  input: CompactionInput,
  messages: readonly Message[],
  withTools: boolean,
): Promise<AssistantMessage | { failed: CompactionFailure; detail?: string }> => {
  const instruction: UserMessage = {
    role: 'user',
    content: summaryInstruction(input.session, input.budget.summaryBudget),
    timestamp: Date.now(),
  }
  const context: Context = {
    systemPrompt: input.systemPrompt,
    messages: [...messages, instruction],
    ...(withTools && input.tools?.length ? { tools: input.tools } : {}),
  }
  let final: AssistantMessage | undefined

  try {
    const stream = input.models.streamSimple(input.model, context, {
      signal: input.signal,
      sessionId: input.session.id,
      // Without an explicit cap a long summary is cut at the model default and lands in `length`
      maxTokens: Math.min(input.budget.summaryBudget, input.model.maxTokens),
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
    return { failed: 'aborted' }
  }

  // Checked before the error stop: most providers report an overflow as one, and `length` with no
  // text is the other shape it takes
  if (isContextOverflow(final, input.budget.contextWindow)) {
    return { failed: 'overflow' }
  }

  if (final.stopReason === 'error') {
    return { failed: 'error', detail: final.errorMessage }
  }

  if (final.stopReason === 'length' || isRecoverableLength(final, input.model.maxTokens)) {
    return { failed: 'length' }
  }

  if (hasToolCall(final)) {
    return { failed: 'toolCall' }
  }

  return final
}

/**
 * A summary request is a prefix of the request the conversation sends anyway — same prompt, same
 * declarations, the messages up to the cut — so the provider can still serve that prefix from its
 * cache. The instruction is the only addition, and it exists in memory for this one request.
 */
const runSummary = async (input: CompactionInput, plan: CutPlan): Promise<SummaryRun> => {
  const { session, provider } = input
  const compaction = session.compaction
  const from = compaction?.compactedSeq ?? 0
  let cutSeq = plan.cutSeq
  let attempts = 0
  let withTools = true
  let requested = false

  for (;;) {
    const replay = replayFrom(session, provider, from, cutSeq)
    const messages = compaction ? [summaryMessage(compaction), ...replay.messages] : replay.messages
    attempts += 1

    // Declarations are kept on the first attempt so the cached prefix still matches; a call that
    // comes back anyway is not executed, it just costs one retry without them
    const result = await requestSummary(input, messages, withTools)

    if (!('failed' in result)) {
      const text = unwrapSummary(textOf(result))

      // The point has to be the range the model actually summarised, which a shortened retry moved
      return text ? { text, usage: result.usage, attempts, cutSeq } : { failed: 'empty' }
    }

    if (result.failed === 'toolCall' && withTools && !requested) {
      withTools = false
      continue
    }

    if (result.failed !== 'overflow' || requested) {
      return result
    }

    // Over budget on the summary itself: swallow half of what this compaction could have covered
    // and try once more, rather than splitting the history into several summaries
    requested = true
    const shorter = from + Math.floor((cutSeq - from) / 2)

    if (shorter <= from || shorter >= cutSeq) {
      return result
    }

    const shorterReplay = replayFrom(session, provider, from, shorter)
    const estimateAfter =
      input.fixed.systemPrompt +
      input.fixed.tools +
      input.budget.summaryBudget +
      [...shorterReplay.tokensBySeq.values()].reduce((total, value) => total + value, 0)

    if (input.estimateBefore - estimateAfter < input.budget.minReduction) {
      return result
    }

    cutSeq = shorter
  }
}

// --- entry point ---------------------------------------------------------------------------------

export type CompactionResult =
  | { status: 'compacted'; compaction: ChatContextCompaction; persisted: boolean }
  | { status: 'noop'; reason: 'no-cut' | 'no-reduction' }
  | { status: 'failed'; reason: CompactionFailure; detail?: string }

type CompactionInput = {
  session: ChatSession
  provider: ModelProvider
  models: Models
  model: Model<Api>
  /** The frozen prompt and declarations this conversation sends. */
  systemPrompt: string
  tools: Context['tools']
  /** The estimated sizes of both fixed parts, which no cut can shrink. */
  fixed: FixedTokens
  budget: ContextBudget
  signal: AbortSignal
  /** The current estimate, which the cut has to improve on by `budget.minReduction`. */
  estimateBefore: number
  /** Set by the run that compacts before its first request; only changes the log. */
  automatic: boolean
}

/**
 * Compacts one conversation: plans a cut, asks the model for a summary of exactly the range it
 * covers, checks that the result really shrinks the context, and moves the stored point forward.
 *
 * Model-side failures are returned rather than thrown: the caller decides whether that is an error
 * (manual) or a warning followed by the request as it was (automatic).
 */
export const compactContext = async (input: CompactionInput): Promise<CompactionResult> => {
  const { session, provider, budget } = input
  const compaction = session.compaction
  const replay = replayFrom(session, provider, compaction?.compactedSeq ?? 0)
  const plan = planCut({
    messages: session.messages,
    tokensBySeq: replay.tokensBySeq,
    compactedSeq: compaction?.compactedSeq ?? 0,
    fixed: input.fixed,
    budget,
    estimateBefore: input.estimateBefore,
  })

  if (!plan) {
    return { status: 'noop', reason: 'no-cut' }
  }

  const startedAt = performance.now()
  const summary = await runSummary(input, plan)

  if ('failed' in summary) {
    console.info(
      '[chat] compaction failed',
      JSON.stringify({
        sessionId: session.id,
        manual: !input.automatic,
        reason: summary.failed,
        detail: summary.detail ? redactSecrets(summary.detail) : undefined,
        tokensBefore: input.estimateBefore,
        durationMs: Math.round(performance.now() - startedAt),
      }),
    )

    return {
      status: 'failed',
      reason: summary.failed,
      ...(summary.detail ? { detail: summary.detail } : {}),
    }
  }

  const next: ChatContextCompaction = {
    summary: summary.text,
    compactedSeq: summary.cutSeq,
    compactedAt: new Date().toISOString(),
    estimatedTokens: 0,
  }
  next.estimatedTokens = estimateAfterCompaction(
    replay.tokensBySeq,
    session.messages,
    next,
    input.fixed,
  )

  // Re-measured on the real text: a summary that came back too long can leave the context where it
  // was, and then the point must not move
  if (input.estimateBefore - next.estimatedTokens < budget.minReduction) {
    return { status: 'noop', reason: 'no-reduction' }
  }

  let persisted = true

  try {
    persisted = updateSessionCompaction(session.id, next)
  } catch (error) {
    // The messages are untouched either way; a run can still use the summary it just received
    persisted = false
    console.error('[chat] failed to store the compaction:', redactSecrets(messageOf(error)))
  }

  console.info(
    '[chat] compaction',
    JSON.stringify({
      sessionId: session.id,
      manual: !input.automatic,
      tokensBefore: input.estimateBefore,
      tokensAfter: next.estimatedTokens,
      summaryTokens: estimateTextTokens(next.summary),
      cutSeq: next.compactedSeq,
      retained: session.messages.filter((message) => message.seq > next.compactedSeq).length,
      summaryInput: summary.usage?.input,
      summaryCacheRead: summary.usage?.cacheRead,
      summaryOutput: summary.usage?.output,
      summaryTotal: summary.usage?.totalTokens,
      attempts: summary.attempts,
      durationMs: Math.round(performance.now() - startedAt),
      persisted,
    }),
  )

  return { status: 'compacted', compaction: next, persisted }
}
