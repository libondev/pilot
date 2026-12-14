import type { ModelCostRates } from '../providers/model-catalog.js'
import type { Tool } from '@earendil-works/pi-ai'
import { isRecord } from '../core/guards.js'

/** Becomes a database key and a file name, so nothing is looked up before it matches; a UUID, not a path. */
export const chatSessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const workspaceFileSuffix = /\.code-workspace$/i

export const isWorkspaceFile = (path: string) => workspaceFileSuffix.test(path)

export type WorkspaceRoot = {
  path: string
  name: string | null
}

export type ChatModelRef = {
  providerId: string
  modelId: string
}

export const modelValueOf = (model: ChatModelRef | null | undefined) =>
  model ? `${model.providerId}/${model.modelId}` : ''

/** The first slash is the boundary, so a model id carrying slashes of its own survives the split. */
export const parseModelValue = (value: unknown): ChatModelRef | null => {
  if (typeof value !== 'string') {
    return null
  }

  const slash = value.indexOf('/')

  return slash > 0 && slash < value.length - 1
    ? { providerId: value.slice(0, slash), modelId: value.slice(slash + 1) }
    : null
}

export const sameModel = (left: ChatModelRef, right: ChatModelRef) =>
  left.providerId === right.providerId && left.modelId === right.modelId

export type ChatContainerKind = 'default' | 'folder' | 'workspace' | 'group'

/** Built in and never removed, so a conversation always has somewhere to land. */
export const defaultChatContainerId = '00000000-0000-0000-0000-000000000000'

export type ChatContainer = {
  id: string
  kind: ChatContainerKind
  name: string
  /** Absolute. The first is the working directory when several roots have to be reduced to one. */
  roots: WorkspaceRoot[]
  file: string | null
  createdAt: string
  /** A root is missing on disk. Its conversations stay readable: the messages live in the database. */
  available: boolean
}

export type ChatRole = 'user' | 'assistant'

/**
 * In scale order. `off` is offered only for a model that says it can be switched off, and every tier
 * above `medium` only for one that declares it: an endpoint that cannot express a tier rejects it or
 * ignores it silently.
 */
export const chatThinkingLevels = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const

export type ChatThinkingLevel = (typeof chatThinkingLevels)[number]

export const isChatThinkingLevel = (value: unknown): value is ChatThinkingLevel =>
  typeof value === 'string' && (chatThinkingLevels as readonly string[]).includes(value)

/**
 * `default` asks for no level at all, so the endpoint keeps its preset. It is out of
 * `chatThinkingLevels` because that list is an ordered scale and the index per-level request
 * parameters are stored under.
 */
export const chatEffortLevels = ['default', ...chatThinkingLevels] as const

export type ChatEffortLevel = (typeof chatEffortLevels)[number]

export const defaultChatEffort: ChatEffortLevel = 'default'

export const isChatEffortLevel = (value: unknown): value is ChatEffortLevel =>
  typeof value === 'string' && (chatEffortLevels as readonly string[]).includes(value)

/** What a model declares it accepts: `off` says it can be switched off; empty means it cannot think. */
export const modelThinkingLevels: readonly ChatThinkingLevel[] = chatThinkingLevels

export const defaultModelThinkingLevels = ['off', 'low', 'high', 'max'] as const

export type ChatThinkingLabels = Partial<Record<ChatThinkingLevel, string>>

/** The level actually used when a stored one is not on a model's list: the nearest at-or-above it, else the ceiling. */
const clampThinkingLevel = (
  level: ChatThinkingLevel,
  levels: readonly ChatThinkingLevel[],
): ChatThinkingLevel => {
  if (levels.includes(level)) {
    return level
  }

  const rank = chatThinkingLevels.indexOf(level)

  return (
    levels.find((candidate) => chatThinkingLevels.indexOf(candidate) >= rank) ??
    levels[levels.length - 1] ??
    'off'
  )
}

/** `default` comes back untouched: it names the endpoint's preset, not a stop to clamp. */
export const clampEffortLevel = (
  level: ChatEffortLevel,
  levels: readonly ChatThinkingLevel[],
): ChatEffortLevel => (level === 'default' ? level : clampThinkingLevel(level, levels))

/**
 * `skills` is part of `systemPrompt` shown on its own; the four add up to the exact prompt tokens the
 * provider reported.
 */
export type ChatUsageContext = {
  systemPrompt: number
  skills: number
  tools: number
  messages: number
}

/** A reply that runs tools asks the model several times; `ChatUsage` describes only the last request. */
export type ChatUsageTotals = {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /**
   * Image output tokens, a subset of `output`. Kept only here, not in columns of its own: pricing is
   * the one reader, and providers that do not report the split leave it absent.
   */
  imageOutput?: number
  /** The same split as `ChatUsage.context`, summed the same way: one fixed part per request. */
  context?: ChatUsageContext
  /** Each request on its own, oldest first; absent on rows stored before the split was kept. */
  requests?: readonly ChatUsageRequest[]
}

export type ChatUsageRequest = {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /** The request's share of the image output, when the provider reported the split. */
  imageOutput?: number
  /** Set for a call a tool made: it is billed at that model's rates, not the reply's. */
  model?: ChatModelRef
  /** Milliseconds between the first and last non-empty output deltas in this request. */
  decodeMs?: number
  /** Tokens streamed during `decodeMs`; excludes unstreamed reasoning and image output. */
  decodeTokens?: number
  totalTokens: number
}

export type ChatUsage = {
  input: number
  output: number
  /** Prompt-cache reads and writes; counted in `totalTokens` and part of the context the model saw. */
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  /** Absent on replies that measured no prompt, and on rows stored before the split was tracked. */
  context?: ChatUsageContext
  /** Absent on replies stored before the rounds were summed; read `input` and the cache fields then. */
  totals?: ChatUsageTotals
}

/** The shape is pxd's `QuestionnaireQuestion`, handed to the component untouched. */
export type ChatQuestion = {
  header: string
  question: string
  multiSelect: boolean
  allowFreeformInput: boolean
  options: { label: string; description: string }[]
}

export type ChatAnswer = {
  selected: string[]
  freeText: string | null
  skipped: boolean
}

/** Keyed by the question's `header`, as the tool result the model reads is. */
export type ChatAnswers = Record<string, ChatAnswer>

/** `requestId` names the answer's recipient, so a submit from a dismissed form cannot finish a question. */
export type ChatQuestionnaire = {
  requestId: string
  questions: ChatQuestion[]
}

/** base64 without the `data:` prefix, which is the shape every provider adapter takes. */
export type ChatImage = {
  data: string
  mimeType: string
  /** The file it came from, when there was one: a thumbnail tooltip and a dump name read it. */
  name?: string
}

export type ChatDraftImage = ChatImage & { id: string }

/** `data` is present only while the picture is live; once stored it is read back by part id. */
export type ChatPicture = {
  id: string
  data?: string
  mimeType: string
}

/** What the provider adapters accept, except bitmap formats that only a canvas can turn into one. */
export const chatImageMimeTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

export type ChatImageMimeType = (typeof chatImageMimeTypes)[number]

export const chatImageExtensionOf: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
} satisfies Record<ChatImageMimeType, string>

/** One prompt's worth of images; past this a request is mostly pictures. */
export const maxChatImages = 8

/** Generated pictures in one reply; their bytes ride on part events and in the reply row. */
export const maxChatOutputImages = 8

/** Decoded bytes of one image: providers charge and cap by pixel count, not by base64 length. */
export const maxChatImageBytes = 5 * 1024 * 1024

/** Decoded bytes of one message's images. Most endpoints stop reading a request around here. */
export const maxChatImagesTotalBytes = 15 * 1024 * 1024

export const chatImageBytesOf = (data: string): number => Math.ceil((data.length * 3) / 4)

export const isChatImageMimeType = (value: unknown): value is ChatImageMimeType =>
  typeof value === 'string' && (chatImageMimeTypes as readonly string[]).includes(value)

/** One page a web tool returned, as the renderer draws it; the text output stays the source of truth. */
export type ChatSource = {
  title: string
  url: string
  snippet?: string
  publishedAt?: string
}

/** Only paths travel: a diff's content comes from the turn's checkpoint. */
export type ChatFileChange = {
  /** Absolute, so the panel can open it and a diff can read it without the workspace in hand. */
  path: string
  status: 'created' | 'modified' | 'deleted'
  added?: number
  removed?: number
}

/**
 * Display only: it rides with the parent's part so a long script is not one silent step, and the model
 * never sees it.
 */
export type ChatNestedCall = {
  id: string
  name: string
  args: string
  status: 'running' | 'ok' | 'error' | 'denied' | 'cancelled'
  durationMs?: number
}

export type ChatPart =
  | {
      id: string
      type: 'text'
      text: string
      /** Hook-provided display override; never stored in the transcript or sent to the model. */
      displayText?: string
    }
  | {
      id: string
      type: 'thinking'
      text: string
      durationMs?: number
      /** True when safety filtering replaced the content with an encrypted payload. */
      redacted?: boolean
    }
  | {
      id: string
      type: 'tool'
      name: string
      /** Pretty-printed, parsed again when the turn is replayed. */
      input: string
      /** Absent while the call is still running. */
      output?: string
      isError?: boolean
      durationMs?: number
      /** Images the call returned (`read` on a png); replayed as blocks on the tool result. */
      images?: ChatPicture[]
      /** Display only: the model reads `output`, and the transcript never replays these. */
      sources?: ChatSource[]
      /** The skill this call loaded, when a `read` landed on a `SKILL.md`; display only. */
      skill?: string
      /** Calls this tool's script made; display only, like `sources`. */
      calls?: ChatNestedCall[]
    }
  | {
      /** An image the user attached to a prompt; the text of the prompt stays in `content`. */
      id: string
      type: 'image'
      /** Absent once stored, like every picture: the bytes live in `message_images`. */
      data?: string
      mimeType: string
      name?: string
    }
  | {
      /** A picture the model returned beside its words; the provider has no block to replay it as. */
      id: string
      type: 'output-image'
      data?: string
      mimeType: string
    }
  | {
      /** Something about the reply itself rather than the answer; never replayed. */
      id: string
      type: 'notice'
      code: 'imageOmitted'
      count: number
    }
  | {
      id: string
      type: 'notice'
      code: 'hookMessage'
      message: string
      /** Present when Pilot wrote the text itself; a hook's own output has no key. */
      translation?: { key: string; params?: Record<string, string> }
    }
  | {
      /** They travel in the transcript because the `tools` list is part of the cached prefix. */
      id: string
      type: 'tools'
      declarations: Tool[]
    }
  | {
      /** Follow-ups for a finished reply; written after the run, never replayed to the model. */
      id: string
      type: 'suggestions'
      items: ChatSuggestion[]
    }
  | {
      /** What the turn changed on disk, written after the run and never replayed. */
      id: string
      type: 'changes'
      /** The prompt this turn answered: what the diff reads its "before" snapshot by. */
      seq: number
      files: ChatFileChange[]
    }

export type ChatImagePart = Extract<ChatPart, { type: 'image' }>
export type ChatOutputImagePart = Extract<ChatPart, { type: 'output-image' }>
export type ChatToolPart = Extract<ChatPart, { type: 'tool' }>

/** A follow-up offered under a finished reply: `label` is the button, `text` what it sends. */
export type ChatSuggestion = {
  label: string
  text: string
}

/**
 * Both what the renderer is sent and what the parts column stores.
 */
export const persistedPartOf = (part: ChatPart): ChatPart => {
  if (part.type === 'text' && part.displayText) {
    const { displayText: _displayText, ...rest } = part
    return rest
  }

  return partRefOf(part)
}

export const partRefOf = (part: ChatPart): ChatPart => {
  if (part.type === 'image') {
    return {
      id: part.id,
      type: 'image',
      mimeType: part.mimeType,
      ...(part.name ? { name: part.name } : {}),
    }
  }

  if (part.type === 'output-image') {
    return { id: part.id, type: 'output-image', mimeType: part.mimeType }
  }

  if (part.type === 'tool' && part.images?.length) {
    return {
      ...part,
      images: part.images.map((image) => ({ id: image.id, mimeType: image.mimeType })),
    }
  }

  return part
}

export const imagesOf = (message: ChatMessage): ChatImagePart[] =>
  (message.parts ?? []).filter((part): part is ChatImagePart => part.type === 'image')

/** The pictures a reply returned, which the next prompt sends back so the model can edit its own output. */
export const outputImagePartsOf = (message: ChatMessage): ChatOutputImagePart[] =>
  (message.parts ?? []).filter((part): part is ChatOutputImagePart => part.type === 'output-image')

export const promptTextOf = (message: ChatMessage) => message.display ?? message.content

export type ChatMessage = {
  id: string
  role: ChatRole
  /** The model context is every message above it while the UI keeps reading all of them. */
  seq: number
  /** The only content of a reply stored before parts existed. */
  content: string
  /** A `/` command keeps `/name args` on screen while `content` carries its expansion. */
  display?: string
  createdAt: string
  /** An assistant turn's steps, or a prompt's images; absent on rows from before parts. */
  parts?: ChatPart[]
  /** Coded, for the renderer's translator. */
  error?: string
  usage?: ChatUsage
  model?: ChatModelRef
  /** Wall time of the whole turn, a continue's halves included; rows from before this clock hold the last request alone. */
  durationMs?: number
  /** The endpoint's own time for the requests behind `usage.totals.output`; tool runs excluded. */
  responseMs?: number
  ttftMs?: number
  /** The process died while streaming; the turn is never replayed as a finished answer. */
  interrupted?: boolean
  /** The user stopped the run: `content` is what had streamed by then, and may be empty. */
  stopped?: boolean
  /** From 0; only replies have versions. */
  variantIndex?: number
  variantCount?: number
}

/**
 * Fresh tokens plus the cache reads and writes. pi's adapters keep the three disjoint, so their sum is
 * the whole prompt.
 */
export const promptTokensOf = (usage: Pick<ChatUsage, 'input' | 'cacheRead' | 'cacheWrite'>) =>
  usage.input + usage.cacheRead + usage.cacheWrite

/**
 * In USD per million tokens. Input, output and the two cache figures are disjoint, as pi's adapters
 * report them, so they are added rather than adjusted for one another. Picture tokens are output
 * tokens, so they carry the same price.
 */
export const usageCostOf = (
  usage: Pick<ChatUsage, 'input' | 'output' | 'cacheRead' | 'cacheWrite'> | undefined,
  cost: ModelCostRates,
) => {
  if (!usage) {
    return 0
  }

  return (
    (usage.input * cost.input +
      usage.output * cost.output +
      usage.cacheRead * cost.cacheRead +
      usage.cacheWrite * cost.cacheWrite) /
    1_000_000
  )
}

/**
 * What a reply cost: its own requests at the model that answered it, and every call a tool made at
 * the model that call named. Rows from before calls carried a model are priced with the reply's.
 */
export const replyCostOf = (
  usage:
    | (Pick<ChatUsageTotals, 'input' | 'output' | 'cacheRead' | 'cacheWrite'> & {
        requests?: readonly ChatUsageRequest[]
      })
    | undefined,
  chatCost: ModelCostRates,
  costOf: (model: ChatModelRef) => ModelCostRates,
): number => {
  if (!usage) {
    return 0
  }

  const tools = (usage.requests ?? []).filter(
    (request): request is ChatUsageRequest & { model: ChatModelRef } => request.model !== undefined,
  )

  if (tools.length === 0) {
    return usageCostOf(usage, chatCost)
  }

  const sumOf = (field: 'input' | 'output' | 'cacheRead' | 'cacheWrite') =>
    tools.reduce((sum, request) => sum + request[field], 0)
  const own = {
    input: Math.max(0, usage.input - sumOf('input')),
    output: Math.max(0, usage.output - sumOf('output')),
    cacheRead: Math.max(0, usage.cacheRead - sumOf('cacheRead')),
    cacheWrite: Math.max(0, usage.cacheWrite - sumOf('cacheWrite')),
  }

  return (
    usageCostOf(own, chatCost) +
    tools.reduce((sum, request) => sum + usageCostOf(request, costOf(request.model)), 0)
  )
}

/** Minimum streamed decode window (ms) before trusting delta-to-delta timing over a burst. */
const minDecodeWindowMs = 50

/**
 * Output generation speed (tokens/s) for the chat model's own requests, measured across each
 * request's streamed decode window (TTFT, tool runs and side-agent calls excluded).
 */
export const outputRateOf = (message: ChatMessage) => {
  const requests = message.usage?.totals?.requests

  if (!requests?.length) {
    return undefined
  }

  let decodeTokens = 0
  let decodeMs = 0

  for (const request of requests) {
    if (request.model !== undefined || !request.decodeMs || !request.decodeTokens) {
      continue
    }

    decodeTokens += request.decodeTokens
    decodeMs += request.decodeMs
  }

  return decodeTokens > 0 && decodeMs >= minDecodeWindowMs
    ? decodeTokens / (decodeMs / 1000)
    : undefined
}

const chatTodoStatuses = ['pending', 'in_progress', 'completed', 'canceled'] as const

export type ChatTodoStatus = (typeof chatTodoStatuses)[number]

export type ChatTodo = {
  label: string
  description: string
  status: ChatTodoStatus
}

/**
 * One fold of the conversation's history. `summary` is stored without its fixed wrapper, which the
 * context builder adds back, so the bytes the model sees stay identical between requests.
 */
export type ChatCompactionSegment = {
  summary: string
  /** Seq of the last stored message this segment covers. */
  coveredSeq: number
  /** When the segment was made; also the timestamp of the synthetic message it becomes. */
  createdAt: string
}

/**
 * The conversation's folded history, oldest segment first. A stored segment is never rewritten — a
 * later compaction appends its own — because folding an earlier summary again is how early facts get
 * squeezed out, and because untouched bytes are bytes a provider can still serve from its cache.
 */
export type ChatContextCompaction = {
  segments: readonly ChatCompactionSegment[]
  /** Last seq any segment covers, so a reader folds the list by one number. */
  compactedSeq: number
  /** When the newest segment was made. */
  compactedAt: string
  /** The whole context after the newest cut: the summaries and the messages they kept. */
  estimatedTokens: number
}

/**
 * A cut rewrites the prompt, so a reply stored before it measured a context the conversation no longer
 * sends, even when the cut kept that reply's own messages. Its usage cannot stand for the current
 * context; the estimate a compaction leaves behind does.
 */
export const replyPredatesCompaction = (
  message: Pick<ChatMessage, 'seq' | 'createdAt'>,
  compaction: Pick<ChatContextCompaction, 'compactedSeq' | 'compactedAt'>,
) =>
  message.seq <= compaction.compactedSeq ||
  Date.parse(message.createdAt) <= Date.parse(compaction.compactedAt)

const isCompactionSegment = (value: unknown): value is ChatCompactionSegment =>
  isRecord(value) &&
  typeof value.summary === 'string' &&
  typeof value.coveredSeq === 'number' &&
  typeof value.createdAt === 'string'

/**
 * The stored record: a JSON chain. JSON that is not a chain is corrupt, so nothing is folded and the
 * full history replays.
 */
export const parseCompactionSegments = (
  stored: string | null,
): ChatCompactionSegment[] | undefined => {
  if (!stored) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(stored)

    return Array.isArray(parsed) && parsed.length && parsed.every(isCompactionSegment)
      ? parsed
      : undefined
  } catch {
    return undefined
  }
}

/**
 * A real summary; a no-op, because there is nothing above the newest turn to fold away or a cut would cost
 * more than it saves; or a cancel.
 */
export type ChatCompactionOutcome =
  | 'compacted'
  | 'nothing-to-cut'
  | 'not-worth-cutting'
  | 'cancelled'

export type ChatSession = {
  id: string
  containerId: string
  /**
   * Fixed from the first message. Null is the built-in behaviour. Editing the agent later never
   * reaches this conversation: its prompt and tool set were frozen beside this id.
   */
  agentId: string | null
  title: string
  /** The title was generated from the first prompt and may still be replaced; a rename clears it. */
  titleAuto: boolean
  createdAt: string
  updatedAt: string
  model: ChatModelRef
  /** Per conversation, because it changes the cost and latency of every request. */
  effort: ChatEffortLevel
  messages: ChatMessage[]
  /** Absent until the conversation is compacted; the raw messages are kept either way. */
  compaction?: ChatContextCompaction
  /** Kept on the session so a conversation reopened after an interruption still shows the plan. */
  todos: ChatTodo[]
}

export type ChatRunStatus = 'done' | 'error' | 'interrupted'

/**
 * An answer only the user can give. Not an outcome: the run is still in flight, its lease is held and
 * it resumes when the answer lands.
 */
export type ChatWaitingKind = 'approval' | 'question' | 'limit'

export type ChatSessionSummary = {
  id: string
  containerId: string
  title: string
  createdAt: string
  updatedAt: string
  model: ChatModelRef
  archived: boolean
  /** The last run's outcome; null before the conversation's first reply. A stop is stored as `read`. */
  runStatus: ChatRunStatus | null
  unread: boolean
  /** Read from the in-flight map on each push, so a crashed process cannot leave a stale "running". */
  running: boolean
  waiting: ChatWaitingKind | null
}

/**
 * A conversation's unsent text, or a New chat's box. The model is not here: a New chat picks it from
 * what is remembered, and a stored conversation keeps it on itself.
 */
export type ChatDraft = {
  id: string
  containerId: string
  /** Null is the built-in behaviour. */
  agentId: string | null
  /** An agent's model applies to this draft without becoming the app-wide default. */
  model: ChatModelRef | null
  /** The box's mention HTML, chips included. Empty when the box is empty. */
  html: string
  createdAt: string
  updatedAt: string
}

export type ChatLimitReason = 'rounds' | 'calls'

/** `unlimited` carries on and turns the budget off in settings, so no later reply pauses either. */
export type ChatLimitDecision = 'continue' | 'stop' | 'unlimited'

export type ChatLimitPause = {
  requestId: string
  reason: ChatLimitReason
  /** Rounds or calls the run has spent, and the budget it hit. */
  used: number
  limit: number
  extensionsLeft: number
}

export type ChatApprovalReason =
  | 'dangerous'
  | 'outside'
  | 'pilot-config'
  | 'worker'
  | 'default'
  | 'guarded'

export type ChatApprovalDecision = 'approved' | 'rejected'

/**
 * `partId` names the tool part the ask belongs to, so the card renders in its place and survives a
 * window reload.
 */
export type ChatApprovalPause = {
  requestId: string
  partId: string
  tool: string
  /** Set when a tool's script asked for the call: the tool whose row carries the card. */
  via?: string
  /** Command or path lines the card shows. */
  command: string[]
  reason: ChatApprovalReason
  /** An "always" answer can be stored only when the call has a scope a rule can name. */
  rememberable: boolean
}

/** Everything about a conversation except its transcript; a `session` event carries only this. */
export type ChatSessionMeta = Omit<ChatSession, 'model' | 'messages'> & {
  model: ChatModelRef | null
}

/** A prompt waiting for the run in flight to end; it belongs to the session, not to the page showing it. */
export type ChatQueuedPrompt = {
  id: string
  /** What the model is sent, already expanded. */
  text: string
  /** The box's shorthand when it differs from `text`: a `/` command and its arguments. */
  display?: string
  imageCount: number
}

/** A queued prompt taken back for editing: the pictures come with it, which the state does not carry. */
export type ChatQueuedPromptContent = {
  text: string
  display?: string
  images: ChatImage[]
}

export type ChatRunState = {
  streaming: boolean
  /** Memory only, never stored. */
  compacting: boolean
  /** Prompts waiting for this run to end, in send order. */
  queue: readonly ChatQueuedPrompt[]
  /** The reply row being written, so a reload can read its pictures by id. */
  replyId?: string
  /** Epoch ms the turn began; the window's live clock counts from it, never from the click. */
  startedAt?: number
  /** The reply's duration before this run appended to it, so a continue keeps one clock and one total. */
  resumeDurationMs?: number
  /** The turn's final time, present once the model finished while the file checkpoint still runs. */
  durationMs?: number
  parts: ChatPart[]
  error?: string
  /** While a failed request is being sent again; memory only, never stored. */
  retrying?: ChatRetryNotice
  questionnaire?: ChatQuestionnaire
  pause?: ChatLimitPause
  approval?: ChatApprovalPause
}

/** How far a request that failed has got through its retries. */
export type ChatRetryNotice = {
  /** 1-based: `1` is the try that has not been retried yet. */
  attempt: number
  /** The last attempt the provider allows before the run fails. */
  attempts: number
}

/**
 * `now` aborts at once; `afterThinking` lets the block finish, because a thought cut mid-block has no
 * signature and no later request can carry it back.
 */
export type ChatAbortMode = 'now' | 'afterThinking'

/** One change to the renderer's transcript; `reset` is what a cut, a fork or a new turn sends. */
export type ChatMessageOp =
  | { op: 'append'; message: ChatMessage }
  | { op: 'replace'; message: ChatMessage }
  | { op: 'remove'; id: string }
  | { op: 'reset'; messages: ChatMessage[] }

export type ChatSessionState = {
  /** The renderer's copy: image bytes are fetched by part id instead. */
  session: ChatSessionMeta & { messages: ChatMessage[] }
  /** Monotonic; orders a snapshot against the events sent while it was read. */
  revision: number
} & ChatRunState

/** One skill the frozen prompt offered, read back out of it: plain text, `…` when the prompt cut it short. */
export type ChatPromptSkill = {
  name: string
  description: string
}

/** What a conversation fixed into its request prefix on the first run. */
export type ChatPromptInfo = {
  /** Null before that run builds it. */
  systemPrompt: string | null
  /** Declared tool names, frozen on the first run. */
  tools: string[]
  /** Skills the stored prompt advertises. */
  skills: ChatPromptSkill[]
}

export type ChatRollbackRestore = 'conversation' | 'code' | 'both'

export type ChatRollbackFile = {
  path: string
  action: 'restore' | 'delete'
  /** The file changed after the turn that snapshotted it, so restoring drops that work too. */
  conflict: boolean
}

export type ChatRollbackPreview = {
  /** Identifies the exact conflicting versions the user can confirm overwriting. */
  confirmation?: string
  messageId: string
  /** Messages from this prompt onwards, what "restore conversation" removes. */
  messages: number
  files: ChatRollbackFile[]
}

export type ChatRollbackOutcome = {
  state: ChatSessionState
  restored: number
  deleted: number
  /** Files the restore could not touch, with the reason shown to the user. */
  failed: { path: string; reason: string }[]
}

export type ModelChoice = {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  /**
   * The stops the model offers, in scale order, `off` included when it accepts being switched off.
   * Empty hides the effort slider.
   */
  thinkingLevels: readonly ChatThinkingLevel[]
  /** Names the model gave its own stops; a level absent here reads with its built-in label. */
  thinkingLevelLabels: ChatThinkingLabels
  /** The stop a `default` request sends; absent means the endpoint named none. */
  defaultThinkingLevel?: ChatThinkingLevel
  available: boolean
  /** Already defaulted in the main process, so the chat can report usage against it. */
  contextWindow: number
  /** Already defaulted in the main process, so the chat can size the compaction budget. */
  maxTokens: number
  /** USD per million tokens. Absent means the user never priced it: the catalog price is used. */
  cost?: ModelCostRates
  /** Whether the saved model accepts image inputs; absent means modalities were not recorded. */
  vision?: boolean
}

/** Distinct from `shared/providers/model-catalog.ts`, which describes model *limits*, not choices. */
export type ChatModelCatalog = {
  models: ModelChoice[]
  /** The models marked `type: 'image'`: `generate_image` draws with one of these. */
  imageModels: ModelChoice[]
  error: string | null
}

/** One conversation's token and cost totals, for the usage overview. */
export type ChatUsageOverviewSession = {
  id: string
  title: string
  model: ChatModelRef
  archived: boolean
  createdAt: string
  updatedAt: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
}

export type ChatUsageOverview = {
  sessions: ChatUsageOverviewSession[]
  /** Total cost of every conversation in this overview, in USD. */
  totalCost: number
  totalTokens: number
}

export type ChatEvent =
  | { type: 'session'; sessionId: string; revision: number; session: ChatSessionMeta }
  | { type: 'messages'; sessionId: string; revision: number; ops: ChatMessageOp[] }
  /** The transient half: streaming, the reply row, its parts and the pause it is holding. */
  | { type: 'run'; sessionId: string; revision: number; run: ChatRunState }
  /** One chunk of text or thinking, appended to the part it names. */
  | { type: 'delta'; sessionId: string; revision: number; partId: string; delta: string }
  | { type: 'part'; sessionId: string; revision: number; part: ChatPart }
  | { type: 'sessions'; sessions: ChatSessionSummary[] }
  | { type: 'containers'; containers: ChatContainer[] }

/** A stored part names its picture, a live one still carries it; both are valid, a third is not. */
const isPictureData = (data: unknown) =>
  data === undefined || (typeof data === 'string' && chatImageBytesOf(data) <= maxChatImageBytes)

const isChatSource = (value: unknown): value is ChatSource =>
  isRecord(value) &&
  typeof value.title === 'string' &&
  typeof value.url === 'string' &&
  (value.snippet === undefined || typeof value.snippet === 'string') &&
  (value.publishedAt === undefined || typeof value.publishedAt === 'string')

const isPart = (value: unknown): value is ChatPart => {
  if (!isRecord(value) || typeof value.id !== 'string') {
    return false
  }

  if (value.type === 'text') {
    return typeof value.text === 'string'
  }

  if (value.type === 'thinking') {
    return (
      typeof value.text === 'string' &&
      (value.durationMs === undefined || typeof value.durationMs === 'number') &&
      (value.redacted === undefined || typeof value.redacted === 'boolean')
    )
  }

  if (value.type === 'output-image') {
    return isChatImageMimeType(value.mimeType) && isPictureData(value.data)
  }

  if (value.type === 'image') {
    return (
      isChatImageMimeType(value.mimeType) &&
      (value.name === undefined || typeof value.name === 'string') &&
      isPictureData(value.data)
    )
  }

  if (value.type === 'notice') {
    if (value.code === 'imageOmitted') {
      return typeof value.count === 'number'
    }

    return (
      value.code === 'hookMessage' &&
      typeof value.message === 'string' &&
      (value.translation === undefined ||
        (isRecord(value.translation) && typeof value.translation.key === 'string'))
    )
  }

  if (value.type === 'tools') {
    return Array.isArray(value.declarations)
  }

  if (value.type === 'suggestions') {
    return (
      Array.isArray(value.items) &&
      value.items.every(
        (item) => isRecord(item) && typeof item.label === 'string' && typeof item.text === 'string',
      )
    )
  }

  if (value.type === 'changes') {
    return (
      typeof value.seq === 'number' &&
      Array.isArray(value.files) &&
      value.files.every(
        (file) =>
          isRecord(file) &&
          typeof file.path === 'string' &&
          (file.status === 'created' || file.status === 'modified' || file.status === 'deleted') &&
          (file.added === undefined || typeof file.added === 'number') &&
          (file.removed === undefined || typeof file.removed === 'number'),
      )
    )
  }

  return (
    value.type === 'tool' &&
    typeof value.name === 'string' &&
    typeof value.input === 'string' &&
    (value.output === undefined || typeof value.output === 'string') &&
    (value.isError === undefined || typeof value.isError === 'boolean') &&
    (value.durationMs === undefined || typeof value.durationMs === 'number') &&
    (value.sources === undefined ||
      (Array.isArray(value.sources) && value.sources.every(isChatSource))) &&
    (value.images === undefined ||
      (Array.isArray(value.images) &&
        value.images.every(
          (image) =>
            isRecord(image) &&
            typeof image.id === 'string' &&
            isChatImageMimeType(image.mimeType) &&
            isPictureData(image.data),
        ))) &&
    (value.calls === undefined ||
      (Array.isArray(value.calls) &&
        value.calls.every(
          (call) =>
            isRecord(call) &&
            typeof call.id === 'string' &&
            typeof call.name === 'string' &&
            typeof call.args === 'string' &&
            (call.status === 'running' ||
              call.status === 'ok' ||
              call.status === 'error' ||
              call.status === 'denied' ||
              call.status === 'cancelled') &&
            (call.durationMs === undefined || typeof call.durationMs === 'number'),
        )))
  )
}

/** JSON, so a hand-edited or truncated value falls back to the plain text. */
export const parseChatParts = (value: unknown): ChatPart[] | undefined => {
  if (typeof value !== 'string' || !value) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(value)

    return Array.isArray(parsed) ? parsed.filter(isPart) : undefined
  } catch {
    return undefined
  }
}

const isChatTodoStatus = (value: unknown): value is ChatTodoStatus =>
  typeof value === 'string' && (chatTodoStatuses as readonly string[]).includes(value)

/** A value written by a newer build may carry more fields. */
const parseChatTodo = (value: unknown): ChatTodo | undefined => {
  if (!isRecord(value) || typeof value.label !== 'string' || !isChatTodoStatus(value.status)) {
    return undefined
  }

  return {
    label: value.label,
    description: typeof value.description === 'string' ? value.description : '',
    status: value.status,
  }
}

/** An unreadable plan reads as "no plan": the panel hides instead of the conversation failing. */
export const parseChatTodos = (value: unknown): ChatTodo[] => {
  if (typeof value !== 'string' || !value) {
    return []
  }

  try {
    const parsed: unknown = JSON.parse(value)

    return Array.isArray(parsed)
      ? parsed.map(parseChatTodo).filter((todo) => todo !== undefined)
      : []
  } catch {
    return []
  }
}

const isCount = (entry: unknown): entry is number =>
  typeof entry === 'number' && Number.isFinite(entry) && entry >= 0

const parseStored = (value: unknown): unknown => {
  if (typeof value !== 'string' || !value) {
    return undefined
  }

  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

const contextOf = (parsed: unknown): ChatUsageContext | undefined => {
  if (
    !isRecord(parsed) ||
    !isCount(parsed.systemPrompt) ||
    !isCount(parsed.skills) ||
    !isCount(parsed.tools) ||
    !isCount(parsed.messages)
  ) {
    return undefined
  }

  return {
    systemPrompt: parsed.systemPrompt,
    skills: parsed.skills,
    tools: parsed.tools,
    messages: parsed.messages,
  }
}

/** Stored context splits are JSON, so a hand-edited or truncated value is dropped, not shown. */
export const parseChatUsageContext = (value: unknown): ChatUsageContext | undefined =>
  contextOf(parseStored(value))

const requestOf = (value: unknown): ChatUsageRequest | undefined => {
  if (
    !isRecord(value) ||
    !isCount(value.input) ||
    !isCount(value.cacheRead) ||
    !isCount(value.cacheWrite) ||
    !isCount(value.output) ||
    !isCount(value.totalTokens)
  ) {
    return undefined
  }

  const model = isRecord(value.model) ? modelRefOf(value.model) : null

  return {
    input: value.input,
    cacheRead: value.cacheRead,
    cacheWrite: value.cacheWrite,
    output: value.output,
    ...(isCount(value.imageOutput) ? { imageOutput: value.imageOutput } : {}),
    ...(model ? { model } : {}),
    ...(isCount(value.decodeMs) ? { decodeMs: value.decodeMs } : {}),
    ...(isCount(value.decodeTokens) ? { decodeTokens: value.decodeTokens } : {}),
    totalTokens: value.totalTokens,
  }
}

/** The stored spelling of a model reference; anything incomplete is no reference at all. */
const modelRefOf = (value: Record<string, unknown>): ChatModelRef | null =>
  typeof value.providerId === 'string' &&
  value.providerId &&
  typeof value.modelId === 'string' &&
  value.modelId
    ? { providerId: value.providerId, modelId: value.modelId }
    : null

const requestsOf = (value: unknown): ChatUsageRequest[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined
  }

  const requests = value.flatMap((entry) => {
    const request = requestOf(entry)

    return request ? [request] : []
  })

  return requests.length ? requests : undefined
}

/** Same rule for the summed rounds: absent means the row predates them, so the last request is read. */
export const parseChatUsageTotals = (value: unknown): ChatUsageTotals | undefined => {
  const parsed = parseStored(value)

  if (
    !isRecord(parsed) ||
    !isCount(parsed.input) ||
    !isCount(parsed.cacheRead) ||
    !isCount(parsed.cacheWrite) ||
    !isCount(parsed.output)
  ) {
    return undefined
  }

  const context = contextOf(parsed.context)
  const requests = requestsOf(parsed.requests)

  return {
    input: parsed.input,
    cacheRead: parsed.cacheRead,
    cacheWrite: parsed.cacheWrite,
    output: parsed.output,
    ...(isCount(parsed.imageOutput) ? { imageOutput: parsed.imageOutput } : {}),
    ...(context ? { context } : {}),
    ...(requests ? { requests } : {}),
  }
}
