import type { ContextBudget } from '../../shared/chat/chat-budget.js'
import type {
  ChatContextCompaction,
  ChatMessage,
  ChatPicture,
  ChatSession,
  ChatUsage,
} from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type {
  Api,
  AssistantMessage,
  Context,
  ImageContent,
  JsonObject,
  Message,
  Model,
  Models,
  Tool,
  ToolResultMessage,
  Usage,
  UserMessage,
} from '@earendil-works/pi-ai'
import { isContextOverflow, isRecoverableLength } from '@earendil-works/pi-ai'
import {
  estimateContextTokens,
  estimateMessageTokens,
  estimateTextTokens,
} from '@earendil-works/pi-ai/utils/estimate'
import { readPartImage, updateSessionCompaction } from '../../shared/chat/chat-store.js'
import { imagesOf, outputImagePartsOf } from '../../shared/chat/chat.js'
import { messageOf } from '../../shared/core/guards.js'
import { defaultModelInput } from '../../shared/providers/model-provider-schema.js'
import { providerHeaderOverride } from '../../shared/providers/model-runtime.js'
import { prunedToolOutput, toolResultText } from './chat-prune.js'
import { logError, logInfo } from './log.js'
import { textOf } from './message-text.js'
import { providerFetch } from './provider-fetch.js'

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
 * The per-turn reminder rides the user turn it belongs to. An adapter with no mid-conversation
 * system message folds every system message into the leading prompt, so a reminder sent as one
 * would move the whole transcript — and end the provider's cached prefix — on every turn.
 */
export const withContext = (
  content: UserMessage['content'],
  context: string | undefined,
): UserMessage['content'] => {
  if (!context) {
    return content
  }

  if (typeof content !== 'string') {
    return [...content, { type: 'text', text: context }]
  }

  return content ? `${content}\n\n${context}` : context
}

type ReplayOptions = {
  /** Whether the model takes pictures at all: a text-only one rejects a request that carries any. */
  images: boolean
  /** The pictures the reply before this prompt returned, with the row that owns their bytes. */
  leading?: { messageId: string; parts: readonly ChatPicture[] }
  /**
   * Messages at or below this seq replay their tool output as a placeholder. The boundary is stored
   * per conversation, so the same history always loses the same bytes at the same place — a rewrite
   * that moved would end the provider's cached prefix on every request.
   */
  pruneBefore?: number
}

const imageBlocks = (messageId: string, parts: readonly ChatPicture[]): ImageContent[] =>
  parts.flatMap((part) => {
    const image = readPartImage(messageId, part)

    return image ? [{ type: 'image', data: image.data, mimeType: image.mimeType }] : []
  })

// Sent with the next prompt, which is how "make it blue" reaches the model that drew the picture
const returnedImageNote = '[the image you returned in the previous reply]'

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
  options: ReplayOptions = { images: false },
): Message[] => {
  const timestamp = Date.parse(message.createdAt) || Date.now()

  if (message.role === 'user') {
    const own = options.images ? imageBlocks(message.id, imagesOf(message)) : []
    const earlier = options.leading
    const leading = options.images && earlier ? imageBlocks(earlier.messageId, earlier.parts) : []
    const blocks = [
      ...(leading.length ? [{ type: 'text' as const, text: returnedImageNote }, ...leading] : []),
      ...(message.content ? [{ type: 'text' as const, text: message.content }] : []),
      ...own,
    ]
    const contextText = (message.parts ?? []).flatMap((part) =>
      part.type === 'context' ? [part.text] : [],
    )[0]

    return [
      {
        role: 'user',
        content: withContext(blocks.length ? blocks : '', contextText),
        timestamp,
      },
    ]
  }

  // A stopped or failed run is still part of what happened: the prompt before it must not sit
  // unanswered, so a reply cut mid-sentence replays as what it was. Only a message with nothing at
  // all — a request that died before producing a byte — has nothing to replay.
  if (!message.content && !message.parts?.length) {
    return []
  }

  // One stored assistant message becomes one assistant message again: splitting a parallel tool
  // batch into several would change the bytes the provider cached
  const content: AssistantMessage['content'] = []
  const results: ToolResultMessage[] = []
  let declarations: Tool[] | undefined
  let producedPicture = false

  for (const part of message.parts ?? []) {
    if (part.type === 'thinking') {
      // OpenAI-compatible adapters strip thinking before sending, so replay strips it too; the
      // others need the stored signature to accept the block back
      if (provider.protocol !== 'openai-completions' && part.signature) {
        content.push({
          type: 'thinking',
          thinking: part.text,
          thinkingSignature: part.signature,
          ...(part.redacted ? { redacted: true } : {}),
        })
      }

      continue
    }

    if (part.type === 'text' && part.text) {
      content.push({ type: 'text', text: part.text })
      continue
    }

    if (part.type === 'tool' && part.output !== undefined) {
      // The stored bytes come back as they were written: re-encoding them would change the bytes the
      // provider's prefix cache was built on
      const pictures = options.images ? imageBlocks(message.id, part.images ?? []) : []
      // The call itself stays: the model still reads what it ran, and only the bulk goes
      const output =
        message.seq <= (options.pruneBefore ?? 0)
          ? prunedToolOutput
          : toolResultText(part.name, part.output)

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
        content: [{ type: 'text', text: output }, ...pictures],
        isError: part.isError === true,
        timestamp,
      })
      continue
    }

    // A picture is named here and sent with the next prompt; a notice about one the run had to drop
    // counts the same way, or that reply would vanish and leave two prompts in a row
    if (part.type === 'output-image' || part.type === 'notice') {
      producedPicture = true
    }

    if (part.type === 'tools') {
      declarations = part.declarations
    }
  }

  // Dropping the row would leave two prompts in a row, which some providers reject outright
  if (producedPicture && !content.length && !results.length) {
    content.push({ type: 'text', text: '[image]' })
  }

  // A row that produced no text, no results and no declarations has nothing to replay
  if (!content.length && !results.length && !declarations) {
    return []
  }

  return [
    ...(content.length
      ? [
          {
            role: 'assistant' as const,
            content,
            api: provider.protocol as Api,
            provider: provider.id,
            model: modelId,
            usage: replayUsage(message.usage),
            stopReason: results.length ? ('toolUse' as const) : ('stop' as const),
            timestamp,
          },
        ]
      : []),
    ...results,
    ...(declarations
      ? [{ role: 'system' as const, content: '', toolsAdded: declarations, timestamp }]
      : []),
  ]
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
  toSeq: number,
  options: ReplayOptions,
): Replay => {
  const messages: Message[] = []
  const tokensBySeq = new Map<number, number>()
  // The reply that just ended, whose pictures the prompt after it sends back
  let returned: ReplayOptions['leading']

  for (const message of session.messages) {
    if (message.seq <= fromSeq || message.seq > toSeq) {
      continue
    }

    const replayed = piMessagesOf(message, provider, session.model.modelId, {
      ...options,
      ...(message.role === 'user' && returned ? { leading: returned } : {}),
    })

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

  return { messages, tokensBySeq }
}

/**
 * The synthetic user message a compaction point becomes. The wrapper is what makes the model read it
 * as history rather than as a request. Its timestamp is the stored compaction time, never
 * `Date.now()`: the bytes of a request have to be identical between turns, and a usage anchor older
 * than this prefix stops counting as an anchor in the estimate below.
 */
/**
 * The wrapper is a fixed string, and the advisor recognises it to keep the summary when it cuts the
 * conversation down to its newest turns.
 */
export const compactionSummaryPrefix =
  'The conversation history before this point was compacted into the following summary:'

const summaryMessage = (compaction: ChatContextCompaction): UserMessage => ({
  role: 'user',
  content: `${compactionSummaryPrefix}\n\n<summary>\n${compaction.summary}\n</summary>`,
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
        usage: replayUsage(undefined),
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

/**
 * Whether a picture may travel to this conversation's model at all: one that never declared its
 * modalities keeps the permissive default, the same one the request itself is built from.
 */
const modelReadsImages = (provider: ModelProvider, modelId: string) => {
  const declared = provider.models.find((entry) => entry.id === modelId)?.modalities?.input

  return (declared?.length ? declared : defaultModelInput).includes('image')
}

/**
 * The messages a request sends: the compaction summary, then everything above its seq. `upToSeq`
 * gives the summary request the same bytes the run sent, cut at its compaction point.
 *
 * `pruneBefore` is the conversation's stored prune boundary: everything at or below it replays its
 * tool output as a placeholder. Passing the stored value, rather than working one out from the
 * history, is what keeps a long conversation's prompt byte-identical from turn to turn.
 */
export const contextMessages = (
  session: ChatSession,
  provider: ModelProvider,
  upToSeq = Number.POSITIVE_INFINITY,
  pruneBefore = 0,
): Message[] => {
  const compaction = session.compaction
  const replay = replayFrom(session, provider, compaction?.compactedSeq ?? 0, upToSeq, {
    images: modelReadsImages(provider, session.model.modelId),
    pruneBefore,
  })
  const messages = repairUnansweredPrompts(replay.messages, provider, session.model.modelId)

  return compaction ? [summaryMessage(compaction), ...messages] : messages
}

export type FixedTokens = {
  systemPrompt: number
  tools: number
}

/**
 * The newest usage block that still describes the current prefix, plus whatever came after it —
 * pi's estimator. The replay gives only the last round of a run a usage block, so the anchor is
 * that round's assistant and the trailing messages are exactly what its input did not contain yet;
 * the double count the first version of this file worked around belonged to the old replay that
 * glued a run into one assistant message.
 *
 * The replayed messages carry neither the system prompt nor the tool declarations, so the fixed
 * prefix is only added when no usage can vouch for it: an anchor's input already included both.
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

const summaryInstruction = (session: ChatSession, summaryBudget: number, strict: boolean) => {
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
    ...(strict
      ? [
          'The tool declarations above are there only to keep this request identical to the conversation. Calling any tool is forbidden; its result would be discarded.',
        ]
      : []),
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

type CompactionFailure = 'aborted' | 'error' | 'length' | 'empty' | 'toolCall' | 'overflow'

type SummaryRun =
  | { text: string; usage: Usage | undefined; attempts: number; cutSeq: number }
  | { failed: CompactionFailure; detail?: string }

/** One summary request: the run's own prefix up to `cutSeq`, plus an instruction as the last message. */
const requestSummary = async (
  input: CompactionInput,
  messages: readonly Message[],
  strict: boolean,
): Promise<AssistantMessage | { failed: CompactionFailure; detail?: string }> => {
  const instruction: UserMessage = {
    role: 'user',
    content: summaryInstruction(input.session, input.budget.summaryBudget, strict),
    timestamp: Date.now(),
  }
  const context: Context = {
    systemPrompt: input.systemPrompt,
    messages: [...messages, instruction],
    // Declarations stay even on a retry: removing them would drop the cached tools prefix
    ...(input.tools?.length ? { tools: input.tools } : {}),
  }
  let final: AssistantMessage | undefined

  try {
    const stream = input.models.streamSimple(input.model, context, {
      signal: input.signal,
      sessionId: input.session.id,
      fetch: providerFetch,
      // Without an explicit cap a long summary is cut at the model default and lands in `length`
      maxTokens: Math.min(input.budget.summaryBudget, input.model.maxTokens),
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
 * A summary request is a byte-for-byte prefix of the request the conversation sends anyway — same
 * prompt, same declarations, the same replayed messages up to the cut. Only the last instruction is
 * new, so the provider serves everything before it from its cache.
 */
const runSummary = async (input: CompactionInput, plan: CutPlan): Promise<SummaryRun> => {
  const { session, provider } = input
  const from = session.compaction?.compactedSeq ?? 0
  let cutSeq = plan.cutSeq
  let strict = false
  let attempts = 0
  let requested = false

  for (;;) {
    // The run's own replay, including repaired prompts and per-turn context messages
    const messages = contextMessages(session, provider, cutSeq)
    attempts += 1

    const result = await requestSummary(input, messages, strict)

    if (!('failed' in result)) {
      const text = unwrapSummary(textOf(result))

      // The point has to be the range the model actually summarised, which a shortened retry moved
      return text ? { text, usage: result.usage, attempts, cutSeq } : { failed: 'empty' }
    }

    // A stray tool call costs one retry; the prefix, including tool declarations, stays unchanged
    if (result.failed === 'toolCall' && !strict) {
      strict = true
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

    const shorterReplay = replayFrom(session, provider, from, shorter, {
      images: modelReadsImages(provider, session.model.modelId),
    })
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
  const replay = replayFrom(
    session,
    provider,
    compaction?.compactedSeq ?? 0,
    Number.POSITIVE_INFINITY,
    { images: modelReadsImages(provider, session.model.modelId) },
  )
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
    logError('chat', 'failed to store the compaction', error)
  }

  logInfo('chat', 'compaction', {
    sessionId: session.id,
    manual: !input.automatic,
    tokensBefore: input.estimateBefore,
    tokensAfter: next.estimatedTokens,
    summaryTokens: estimateTextTokens(next.summary),
    cutSeq: next.compactedSeq,
    retained: session.messages.filter((message) => message.seq > next.compactedSeq).length,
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
