import type { ModelCostRates } from '../providers/model-catalog.js'
import type { WorkspaceRoot } from '../workspace/connections.js'
import type { Tool } from '@earendil-works/pi-ai'
import { isRecord } from '../core/guards.js'

export type { WorkspaceRoot } from '../workspace/connections.js'

/** Becomes a database key and a file name, so nothing is looked up before it matches; a UUID, not a path. */
export const chatSessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const entityIdPattern = /^[A-Za-z0-9_-]{1,64}$/

export const isEntityId = (value: unknown): value is string =>
  typeof value === 'string' && entityIdPattern.test(value)

const workspaceFileSuffix = /\.code-workspace$/i

export const isWorkspaceFile = (path: string) => workspaceFileSuffix.test(path)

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
  /** Each request on its own, oldest first. */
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
  /** Billing time for session-level requests that have no reply to date them. */
  usedAt?: string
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
  /** Absent on replies that measured no prompt. */
  context?: ChatUsageContext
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
  /** Read back from the row after its process died: answering continues the interrupted reply. */
  restored?: true
}

/** base64 without the `data:` prefix, which is the shape every provider adapter takes. */
export type ChatImage = {
  data: string
  mimeType: string
  /** The file it came from, when there was one: a thumbnail tooltip and a dump name read it. */
  name?: string
}

export type ChatDraftImage = ChatImage & { id: string }

/** What the provider adapters accept, except bitmap formats that only a canvas can turn into one. */ export const chatImageMimeTypes =
  ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

export type ChatImageMimeType = (typeof chatImageMimeTypes)[number]

export const chatImageExtensionOf: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
} satisfies Record<ChatImageMimeType, string>

/** One prompt's worth of images; past this a request is mostly pictures. */
export const maxChatImages = 8

/** One prompt's worth of referenced conversations; keeps combined inline context bounded. */
export const maxChatSessionRefs = 5

/** Reference to another conversation attached to a prompt; `title` is a snapshot for deleted targets. */
export type ChatSessionRef = {
  sessionId: string
  title: string
}

/** One prompt's worth of mentioned agents. */
export const maxChatAgentRefs = 8

/** Snapshot of a mentioned agent attached to a prompt; `name` survives deletion or rename. */
export type ChatAgentRef = {
  agentId: string
  name: string
}

export const isValidAgentRef = (value: unknown): value is ChatAgentRef =>
  isRecord(value) && isEntityId(value.agentId) && typeof value.name === 'string'

/** Generated pictures in one reply; their bytes ride on part events and in the reply row. */
export const maxChatOutputImages = 8

/** Decoded bytes of one image: providers charge and cap by pixel count, not by base64 length. */
export const maxChatImageBytes = 5 * 1024 * 1024

/** Decoded bytes of one message's images. Most endpoints stop reading a request around here. */
export const maxChatImagesTotalBytes = 15 * 1024 * 1024

export const chatImageBytesOf = (data: string): number => Math.ceil((data.length * 3) / 4)

/** `data` is present only while the picture is live; once stored it is read back by part id. */
export type ChatPicture = {
  id: string
  data?: string
  mimeType: string
}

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
  subject?: Record<string, unknown>
}

/** A follow-up offered under a finished reply: `label` is the button, `text` what it sends. */
export type ChatSuggestion = {
  label: string
  text: string
}

/** Display-only provenance of a tool call: which environment ran it and where. */
export type ChatToolEnvironment =
  | { kind: 'local'; platform: 'win32' | 'darwin' | 'linux'; cwd: string }
  | { kind: 'wsl'; distro: string; cwd: string }
  | { kind: 'ssh'; hostLabel: string; cwd: string }
  | { kind: 'codespace'; name: string; cwd: string }

export type ChatPart =
  | {
      id: string
      type: 'text'
      text: string
      /** Hook-provided display override; never stored in the transcript or sent to the model. */
      displayText?: string
      [key: string]: unknown
    }
  | {
      id: string
      type: 'thinking'
      text: string
      durationMs?: number
      /** True when safety filtering replaced the content with an encrypted payload. */
      redacted?: boolean
      [key: string]: unknown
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
      /** Calls this tool's script made; display only, like `sources`. */
      calls?: ChatNestedCall[]
      /** Persisted child subagent session linked to this tool call; display only. */
      childSessionId?: string
      /** Which environment ran the call; display only, written by the main process at call start. */
      environment?: ChatToolEnvironment
      [key: string]: unknown
    }
  | {
      /** An image the user attached to a prompt; the text of the prompt stays in `content`. */
      id: string
      type: 'image'
      /** Absent once stored, like every picture: the bytes live in `message_images`. */
      data?: string
      mimeType: string
      name?: string
      [key: string]: unknown
    }
  | {
      /** A conversation referenced by a prompt; its content freezes into `transcript` on run start. */
      id: string
      type: 'session-ref'
      sessionId: string
      title: string
      [key: string]: unknown
    }
  | {
      /** An agent mentioned by a prompt; its `name` is a snapshot for deleted agents. */
      id: string
      type: 'agent-ref'
      agentId: string
      name: string
      [key: string]: unknown
    }
  | {
      /** A steered prompt absorbed by the reply in flight; its id is the queue item's. */
      id: string
      type: 'prompt'
      text: string
      display?: string
      images?: {
        id: string
        type: 'image'
        data?: string
        mimeType: string
        name?: string
        [key: string]: unknown
      }[]
      sessionRefs?: {
        id: string
        type: 'session-ref'
        sessionId: string
        title: string
        [key: string]: unknown
      }[]
      agentRefs?: {
        id: string
        type: 'agent-ref'
        agentId: string
        name: string
        [key: string]: unknown
      }[]
      [key: string]: unknown
    }
  | {
      /** A picture the model returned beside its words; the provider has no block to replay it as. */
      id: string
      type: 'output-image'
      data?: string
      mimeType: string
      [key: string]: unknown
    }
  | {
      /** Something about the reply itself rather than the answer; never replayed. */
      id: string
      type: 'notice'
      code: 'imageOmitted'
      count: number
      [key: string]: unknown
    }
  | {
      id: string
      type: 'notice'
      code: 'hookMessage'
      message: string
      /** Present when Pilot wrote the text itself; a hook's own output has no key. */
      translation?: { key: string; params?: Record<string, string> }
      [key: string]: unknown
    }
  | {
      /** They travel in the transcript because the `tools` list is part of the cached prefix. */
      id: string
      type: 'tools'
      declarations?: Tool[]
      /** Sent to the renderer in place of the declarations: the tokens they occupy. */
      tokens?: number
      [key: string]: unknown
    }
  | {
      /** Follow-ups for a finished reply; written after the run, never replayed to the model. */
      id: string
      type: 'suggestions'
      items: ChatSuggestion[]
      [key: string]: unknown
    }
  | {
      /** What the turn changed on disk, written after the run and never replayed. */
      id: string
      type: 'changes'
      /** The prompt this turn answered: what the diff reads its "before" snapshot by. */
      seq: number
      files: ChatFileChange[]
      [key: string]: unknown
    }
  | {
      /** Marks a user-role row created by an internal wakeup (e.g. `@leader` or background subagent completion). */
      id: string
      type: 'wakeup'
      [key: string]: unknown
    }

type ChatImagePart = Extract<ChatPart, { type: 'image' }>
export type ChatPromptPart = Extract<ChatPart, { type: 'prompt' }>
type ChatOutputImagePart = Extract<ChatPart, { type: 'output-image' }>
export type ChatSessionRefPart = Extract<ChatPart, { type: 'session-ref' }>
export type ChatAgentRefPart = Extract<ChatPart, { type: 'agent-ref' }>
export type ChatToolPart = Extract<ChatPart, { type: 'tool' }>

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

  if (part.type === 'prompt' && part.images?.length) {
    return {
      ...part,
      images: part.images.map((image) => ({
        id: image.id,
        type: 'image' as const,
        mimeType: image.mimeType,
        ...(image.name ? { name: image.name } : {}),
      })),
    }
  }

  return part
}

export const imagesOf = (message: ChatMessage): ChatImagePart[] =>
  (message.parts ?? []).filter((part): part is ChatImagePart => part.type === 'image')

export const sessionRefsOf = (message: ChatMessage): ChatSessionRefPart[] =>
  (message.parts ?? []).filter((part): part is ChatSessionRefPart => part.type === 'session-ref')

export const agentRefsOf = (message: ChatMessage): ChatAgentRefPart[] =>
  (message.parts ?? []).filter((part): part is ChatAgentRefPart => part.type === 'agent-ref')

/** Every agent a conversation's history mentions, in first-seen order. */
export const mentionedAgentIdsOf = (messages: readonly ChatMessage[]): string[] => {
  const ids: string[] = []

  for (const message of messages) {
    for (const part of message.parts ?? []) {
      if (part.type === 'agent-ref') {
        ids.push(part.agentId)
      } else if (part.type === 'prompt') {
        for (const ref of part.agentRefs ?? []) {
          ids.push(ref.agentId)
        }
      }
    }
  }

  return ids
}

/** The pictures a reply returned, which the next prompt sends back so the model can edit its own output. */
export const outputImagePartsOf = (message: ChatMessage): ChatOutputImagePart[] =>
  (message.parts ?? []).filter((part): part is ChatOutputImagePart => part.type === 'output-image')

export const promptTextOf = (message: ChatMessage) => message.display ?? message.content

export type ChatMessage = {
  id: string
  role: ChatRole
  /** The model context is every message above it while the UI keeps reading all of them. */
  seq: number
  /** Plain text of the message's text parts. */
  content: string
  /** A `/` command keeps `/name args` on screen while `content` carries its expansion. */
  display?: string
  createdAt: string
  /** An assistant turn's steps, or a prompt's images. */
  parts?: ChatPart[]
  /** Coded, for the renderer's translator. */
  error?: string
  usage?: ChatUsage
  model?: ChatModelRef
  /** Wall time of the whole turn, a continue's halves included. */
  durationMs?: number
  /** The endpoint's own time for the requests behind `usage.totals.output`; tool runs excluded. */
  responseMs?: number
  ttftMs?: number
  /** The process died while streaming; the turn is never replayed as a finished answer. */
  interrupted?: boolean
  /** The user stopped the run: `content` is what had streamed by then, and may be empty. */
  stopped?: boolean
  /** The model hit its output token limit mid-reply, so the answer stops unfinished. */
  truncated?: boolean
  /** From 0; only replies have versions. */
  variantIndex?: number
  variantCount?: number
}

/** A reply cut short: the user stopped it, it hit the output limit, its process died, or a request failed. */
export const isIncompleteReply = (reply: {
  error?: string | null
  interrupted?: boolean | number
  stopped?: boolean | number
  truncated?: boolean | number
}) => Boolean(reply.error || reply.interrupted || reply.stopped || reply.truncated)

/** One stored message's lightweight history for counts, cost and token-speed charts. */
export type ChatHistoryEntry = Pick<
  ChatMessage,
  'id' | 'seq' | 'role' | 'createdAt' | 'model' | 'usage' | 'ttftMs'
> & {
  /** Only a user message carries it: the outline label for a question that may not be loaded yet. */
  prompt?: ChatHistoryPrompt
}

/** What the TOC needs from a question without loading its message. */
type ChatHistoryPrompt = {
  /** One line of prompt text, cut to a fixed length. */
  text: string
  images: number
}

export type ChatHistory = {
  hasEarlier: boolean
  entries: readonly ChatHistoryEntry[]
}

export type ChatMessagePage = {
  messages: ChatMessage[]
  hasEarlier: boolean
}

/** How much of the tail of a conversation opens at once, before older pages are asked for. */
export const chatHistoryPageChars = 50_000

/** Raw payload one page may still carry: folded tool output is large in bytes but small on screen. */
export const chatHistoryPageRawChars = 2_000_000

/** Below both floors a short trailing prompt still pulls the message above it onto the same page. */
const chatHistoryPageMinChars = 4_000
const chatHistoryPageMinRawChars = 64_000

/** A picture part keeps only its id, so its raw size misses the space its thumbnail takes. */
const imagePartChars = 2048
const outputImagePartChars = 4096
const sessionRefPartChars = 128
const agentRefPartChars = 96

const stringSizeOf = (value: unknown): number => {
  if (typeof value === 'string') {
    return value.length
  }

  if (Array.isArray(value)) {
    return value.reduce((sum, item) => sum + stringSizeOf(item), 0)
  }

  if (value && typeof value === 'object') {
    return Object.values(value).reduce((sum, item) => sum + stringSizeOf(item), 0)
  }

  return 0
}

/**
 * What a message puts on screen: its text parts, with folded tool and thinking parts counted only by
 * their summary row. Raw parts size would cut a tool-heavy reply's page down to one message.
 */
export const messageShownSizeOf = (message: ChatMessage) => {
  let size = 128

  for (const part of message.parts ?? []) {
    if (part.type === 'text') {
      size += part.text.length
    } else if (part.type === 'image') {
      size += imagePartChars
    } else if (part.type === 'output-image') {
      size += outputImagePartChars
    } else if (part.type === 'session-ref') {
      size += sessionRefPartChars
    } else if (part.type === 'agent-ref') {
      size += agentRefPartChars
    } else if (part.type === 'prompt') {
      size += part.text.length + (part.display?.length ?? 0)
      size += (part.images?.length ?? 0) * imagePartChars
      size += (part.sessionRefs?.length ?? 0) * sessionRefPartChars
      size += (part.agentRefs?.length ?? 0) * agentRefPartChars
    }
  }

  return size
}

const messageRawSizeOf = (message: ChatMessage) =>
  128 +
  (message.parts?.length ? stringSizeOf(message.parts) : message.content.length) +
  (message.display?.length ?? 0)

/**
 * First index of the newest suffix that fits both budgets; one huge item still fits alone. The raw
 * ceiling stops a page of big folded payloads from growing without bound.
 */
export const pageStartOf = <T>(
  items: readonly T[],
  sizeOf: (item: T) => number,
  budget = chatHistoryPageChars,
  rawSizeOf: (item: T) => number = () => 0,
  rawBudget = chatHistoryPageRawChars,
): number => {
  const minShown = Math.min(chatHistoryPageMinChars, Math.floor(budget / 10))
  const minRaw = Math.min(chatHistoryPageMinRawChars, Math.floor(rawBudget / 10))
  let start = items.length
  let total = 0
  let raw = 0

  while (start > 0) {
    const item = items[start - 1]!
    const size = sizeOf(item)
    const rawSize = rawSizeOf(item)
    const hasEnoughOnPage = start < items.length && (total >= minShown || raw >= minRaw)

    if (hasEnoughOnPage && (total + size > budget || raw + rawSize > rawBudget)) {
      break
    }

    total += size
    raw += rawSize
    start -= 1
  }

  return start
}

export const pageOfMessages = (
  messages: readonly ChatMessage[],
  budget = chatHistoryPageChars,
  rawBudget = chatHistoryPageRawChars,
): ChatMessagePage => {
  const start = pageStartOf(messages, messageShownSizeOf, budget, messageRawSizeOf, rawBudget)

  return { messages: messages.slice(start), hasEarlier: start > 0 }
}

/** Long enough for a tooltip, short enough that every question stays a one-line entry. */
const outlinePromptChars = 120

/** What the metadata columns store per row so list/view reads never parse `parts` blobs. */
type ChatMessageMeta = {
  shownLen: number
  tocPreview: string | null
  imageCount: number
  toolCallCount: number
}

const truncateOutlineText = (raw: string) => {
  const text = raw.replace(/\s+/g, ' ').trim()

  return text.length > outlinePromptChars ? `${text.slice(0, outlinePromptChars)}…` : text
}

const outlinePromptOf = (message: ChatMessage): ChatHistoryPrompt => ({
  text: truncateOutlineText(promptTextOf(message)),
  images: imagesOf(message).length,
})

/** Computes the in-row metadata written alongside `messages.parts`. */
export const messageMetaOf = (
  role: ChatRole,
  parts: readonly ChatPart[],
  display?: string | null,
): ChatMessageMeta => {
  let shownLen = 128
  let imageCount = 0
  let toolCallCount = 0
  let text = ''
  let wakeup = false

  for (const part of parts) {
    if (part.type === 'text') {
      shownLen += part.text.length
      if (role === 'user' && !display) {
        text += part.text
      }
    } else if (part.type === 'image') {
      shownLen += imagePartChars
      if (role === 'user') {
        imageCount += 1
      }
    } else if (part.type === 'output-image') {
      shownLen += outputImagePartChars
    } else if (part.type === 'session-ref') {
      shownLen += sessionRefPartChars
    } else if (part.type === 'agent-ref') {
      shownLen += agentRefPartChars
    } else if (part.type === 'wakeup') {
      wakeup = true
    } else if (part.type === 'prompt') {
      shownLen += part.text.length + (part.display?.length ?? 0)
      shownLen += (part.images?.length ?? 0) * imagePartChars
      shownLen += (part.sessionRefs?.length ?? 0) * sessionRefPartChars
      shownLen += (part.agentRefs?.length ?? 0) * agentRefPartChars
    } else if (part.type === 'tool') {
      toolCallCount += 1
    }
  }

  return {
    shownLen,
    tocPreview: role === 'user' && !wakeup ? truncateOutlineText(display ?? text) : null,
    imageCount,
    toolCallCount,
  }
}

const compactHistoryRequests = (
  requests: readonly ChatUsageRequest[] | undefined,
): ChatUsageRequest[] | undefined => {
  if (!requests || requests.length <= 1) {
    return requests ? [...requests] : undefined
  }

  const byModel = new Map<string, ChatUsageRequest>()

  for (const request of requests) {
    const key = request.model ? modelValueOf(request.model) : ''
    const existing = byModel.get(key)

    if (!existing) {
      byModel.set(key, { ...request })
      continue
    }

    existing.input += request.input
    existing.cacheRead += request.cacheRead
    existing.cacheWrite += request.cacheWrite
    existing.output += request.output
    existing.totalTokens += request.totalTokens

    if (request.imageOutput !== undefined) {
      existing.imageOutput = (existing.imageOutput ?? 0) + request.imageOutput
    }

    if (request.decodeMs !== undefined) {
      existing.decodeMs = (existing.decodeMs ?? 0) + request.decodeMs
    }

    if (request.decodeTokens !== undefined) {
      existing.decodeTokens = (existing.decodeTokens ?? 0) + request.decodeTokens
    }

    if (request.usedAt && (!existing.usedAt || request.usedAt > existing.usedAt)) {
      existing.usedAt = request.usedAt
    }
  }

  return [...byModel.values()]
}

const compactHistoryUsage = (usage: ChatUsage | undefined): ChatUsage | undefined => {
  if (!usage?.totals?.requests || usage.totals.requests.length <= 1) {
    return usage
  }

  return {
    ...usage,
    totals: {
      ...usage.totals,
      requests: compactHistoryRequests(usage.totals.requests),
    },
  }
}

export const historyEntryOf = (message: ChatMessage): ChatHistoryEntry => {
  const { id, seq, role, createdAt, model, ttftMs } = message
  const usage = compactHistoryUsage(message.usage)

  return {
    id,
    seq,
    role,
    createdAt,
    ...(model ? { model } : {}),
    ...(usage ? { usage } : {}),
    ...(typeof ttftMs === 'number' ? { ttftMs } : {}),
    ...(role === 'user' && !isWakeupMessage(message) ? { prompt: outlinePromptOf(message) } : {}),
  }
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

/** Conversation tokens paid at the reply's own model, and tool-call tokens paid at the model each call named. */
type ReplyCost = {
  conversation: number
  tools: number
}

export const replyCostPartsOf = (
  usage:
    | (Pick<ChatUsageTotals, 'input' | 'output' | 'cacheRead' | 'cacheWrite'> & {
        requests?: readonly ChatUsageRequest[]
      })
    | undefined,
  chatCost: ModelCostRates,
  costOf: (model: ChatModelRef) => ModelCostRates,
): ReplyCost => {
  if (!usage) {
    return { conversation: 0, tools: 0 }
  }

  const tools = (usage.requests ?? []).filter(
    (request): request is ChatUsageRequest & { model: ChatModelRef } => request.model !== undefined,
  )

  if (tools.length === 0) {
    return { conversation: usageCostOf(usage, chatCost), tools: 0 }
  }

  const sumOf = (field: 'input' | 'output' | 'cacheRead' | 'cacheWrite') =>
    tools.reduce((sum, request) => sum + request[field], 0)
  const own = {
    input: Math.max(0, usage.input - sumOf('input')),
    output: Math.max(0, usage.output - sumOf('output')),
    cacheRead: Math.max(0, usage.cacheRead - sumOf('cacheRead')),
    cacheWrite: Math.max(0, usage.cacheWrite - sumOf('cacheWrite')),
  }

  return {
    conversation: usageCostOf(own, chatCost),
    tools: tools.reduce((sum, request) => sum + usageCostOf(request, costOf(request.model)), 0),
  }
}

/** Minimum streamed decode window (ms) before trusting delta-to-delta timing over a burst. */
const minDecodeWindowMs = 50

/**
 * Output generation speed (tokens/s) for the chat model's own requests, measured across each
 * request's streamed decode window (TTFT, tool runs and side-agent calls excluded).
 */
export const outputRateOf = (message: Pick<ChatMessage, 'usage'>) => {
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
  /**
   * The tool declarations loaded by transcript events up to `coveredSeq`, replayed right after the
   * summary: a cut replaces the messages that carried them, not the machine state they left behind.
   */
  tools: Tool[]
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

const isToolDeclaration = (value: unknown): value is Tool =>
  isRecord(value) &&
  typeof value.name === 'string' &&
  typeof value.description === 'string' &&
  isRecord(value.parameters)

const isCompactionSegment = (value: unknown): value is ChatCompactionSegment =>
  isRecord(value) &&
  typeof value.summary === 'string' &&
  typeof value.coveredSeq === 'number' &&
  typeof value.createdAt === 'string' &&
  Array.isArray(value.tools) &&
  value.tools.every(isToolDeclaration)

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

export type SharedNote = {
  sessionId: string
  name: string
  content: string
  authorAgentId: string | null
  authorName: string
  updatedAt: string
}

const sharedBoardKinds = ['dispatch', 'update', 'result', 'error', 'note'] as const
export type SharedBoardKind = (typeof sharedBoardKinds)[number]

export const sharedBoardOutcomes = ['completed', 'error', 'aborted'] as const
export type SharedBoardOutcome = (typeof sharedBoardOutcomes)[number]

export const isSharedBoardOutcome = (value: unknown): value is SharedBoardOutcome =>
  typeof value === 'string' && (sharedBoardOutcomes as readonly string[]).includes(value)

export const sharedTaskStatuses = ['pending', 'in_progress', 'blocked', 'done'] as const

export type SharedTaskStatus = (typeof sharedTaskStatuses)[number]

export const isSharedTaskStatus = (value: unknown): value is SharedTaskStatus =>
  typeof value === 'string' && (sharedTaskStatuses as readonly string[]).includes(value)

export type SharedTask = {
  id: number
  sessionId: string
  title: string
  description?: string
  status: SharedTaskStatus
  owner?: string
  dependsOn?: number[]
  files?: string[]
  note?: string
  createdAt: string
  updatedAt: string
}

export type SharedTaskFileConflict = {
  taskId: number
  title: string
  owner?: string
  files: string[]
}

export type SharedTaskCreateInput = {
  title: string
  description?: string
  status?: SharedTaskStatus
  owner?: string
  dependsOn?: number[]
  files?: string[]
  note?: string
}

export type SharedTaskUpdateInput = {
  title?: string
  description?: string
  status?: SharedTaskStatus
  owner?: string | null
  dependsOn?: number[]
  files?: string[]
  note?: string
}

export type SharedBoardEntry = {
  id: string
  sessionId: string
  seq: number
  authorSessionId: string | null
  authorAgentId: string | null
  authorName: string
  kind: SharedBoardKind
  body: string
  mentions?: string[]
  /** Task thread shared by a dispatch, the posts of the member it spawned, and its result. */
  threadId?: string
  /** Direct recipient agent id for one-to-one entries such as a dispatch. */
  targetAgentId?: string
  /** seq of the entry this one answers, e.g. a result or error pointing at its dispatch. */
  replyToSeq?: number
  /** Files the member reported changing when it settled. */
  files?: string[]
  /** Terminal outcome a settled subagent reported. */
  outcome?: SharedBoardOutcome
  createdAt: string
}

export type ChatSubagentSummary = {
  id: string
  parentSessionId: string
  parentToolCallId?: string
  agentId: string | null
  agentName: string
  role?: string
  model: ChatModelRef
  title: string
  createdAt: string
  updatedAt: string
  runStatus: ChatRunStatus | null
  running: boolean
  waiting: ChatWaitingKind | null
  messageCount: number
}

export type ChatSession = {
  id: string
  containerId: string
  /** Set when this session is a persisted child subagent conversation. */
  parentSessionId?: string
  /** Parent tool call that spawned this child session. */
  parentToolCallId?: string
  /** Delegated agent display name snapshot for child sessions. */
  subagentName?: string
  /** Squad role snapshot for delegated child sessions. */
  subagentRole?: string
  /** Set when this session belongs to a squad. */
  squadId?: string | null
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
  /** Request-level totals for session-level side calls (titles, follow-up suggestions). */
  sideUsage?: ChatUsageTotals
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
  /** Set when a squad is picked for this new conversation. */
  squadId?: string | null
  /** An agent's model applies to this draft without becoming the app-wide default. */
  model: ChatModelRef | null
  /** The box's mention HTML, chips included. Empty when the box is empty. */
  html: string
  createdAt: string
  updatedAt: string
}

type ChatLimitReason = 'rounds' | 'calls'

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

export type ChatApprovalReason = 'dangerous' | 'outside' | 'pilot-config' | 'default' | 'guarded'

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
  /** Read back from the row after its process died: answering continues the interrupted reply. */
  restored?: true
}

/** Everything about a conversation except its transcript; a `session` event carries only this. */
export type ChatSessionMeta = Omit<ChatSession, 'model' | 'messages'> & {
  model: ChatModelRef | null
}

/** `steer` joins the reply in flight at its next boundary; `followUp` waits for the run to finish. */
export type ChatQueuePromptMode = 'steer' | 'followUp'

export const chatQueueDrainModes = ['one', 'all'] as const
export type ChatQueueDrainMode = (typeof chatQueueDrainModes)[number]

export const chatAfterFailedRunPolicies = ['keep', 'continue', 'withdraw'] as const
type ChatAfterFailedRunPolicy = (typeof chatAfterFailedRunPolicies)[number]

type ChatQueuePolicy = {
  afterFailedRun: ChatAfterFailedRunPolicy
  steeringMode: ChatQueueDrainMode
  followUpMode: ChatQueueDrainMode
}

export const isChatQueueDrainMode = (value: unknown): value is ChatQueueDrainMode =>
  typeof value === 'string' && (chatQueueDrainModes as readonly string[]).includes(value)

export const isChatAfterFailedRunPolicy = (value: unknown): value is ChatAfterFailedRunPolicy =>
  typeof value === 'string' && (chatAfterFailedRunPolicies as readonly string[]).includes(value)

export const chatQueuePolicyOf = (raw: {
  afterFailedRun?: unknown
  steeringMode?: unknown
  followUpMode?: unknown
}): ChatQueuePolicy => ({
  afterFailedRun: isChatAfterFailedRunPolicy(raw.afterFailedRun) ? raw.afterFailedRun : 'keep',
  steeringMode: isChatQueueDrainMode(raw.steeringMode) ? raw.steeringMode : 'one',
  followUpMode: isChatQueueDrainMode(raw.followUpMode) ? raw.followUpMode : 'one',
})

/** A prompt waiting for the run in flight to end; it belongs to the session, not to the page showing it. */
export type ChatQueuedPrompt = {
  id: string
  /** What the model is sent, already expanded. */
  text: string
  /** The box's shorthand when it differs from `text`: a `/` command and its arguments. */
  display?: string
  imageCount: number
  /** Present when the prompt references other conversations. */
  sessionRefCount?: number
  /** Present when the prompt mentions agents. */
  agentRefCount?: number
  mode: ChatQueuePromptMode
  /** True when queued by an internal wakeup rather than typed by the user. */
  internal?: boolean
}

/** A queued prompt taken back for editing: the pictures come with it, which the state does not carry. */
export type ChatQueuedPromptContent = {
  text: string
  display?: string
  images: ChatImage[]
  sessionRefs: ChatSessionRef[]
  agentRefs: ChatAgentRef[]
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
  | { op: 'reset'; messages: ChatMessage[]; history: ChatHistory }

export type ChatSessionState = {
  /** The renderer's copy: image bytes are fetched by part id instead. */
  session: ChatSessionMeta & { messages: ChatMessage[]; history: ChatHistory }
  /** Monotonic; orders a snapshot against the events sent while it was read. */
  revision: number
  /** Bundled by `chat.get` to avoid extra round-trips on session switch. */
  draft?: ChatDraft | null
  hasDraftImages?: boolean
  subagents?: ChatSubagentSummary[]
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
  /** The system message appended while the prompt inputs differ from what was frozen; null when they match. */
  updates: string | null
  /** The last message seq the conversation held when that update was rendered; null with it. */
  updateSeq: number | null
}

export type ChatRollbackRestore = 'conversation' | 'code' | 'both'

type ChatRollbackFile = {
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
  /** The models carrying the `image` role: `generate_image` draws with one of these. */
  imageModels: ModelChoice[]
  /** The models carrying the `decision` role: `decision` and classifier hooks use one of these. */
  decisionModels: ModelChoice[]
  error: string | null
}

/** One conversation's identity in the usage overview, kept apart from what it spent. */
export type ChatUsageOverviewSession = {
  id: string
  /** Set for a child subagent session; its usage rolls up to the ancestor without one. */
  parentSessionId?: string
  /** The workspace the conversation lives in. */
  containerId: string
  title: string
  archived: boolean
  createdAt: string
  updatedAt: string
}

/** One persisted billing line (an assistant reply or a side call) before it is priced. */
export type ChatUsageRow = {
  id: string
  parentSessionId?: string
  containerId: string
  archived: boolean
  createdAt: string
  updatedAt: string
  title: string
  model: ChatModelRef
  /** The reply's own timestamp: the day its usage was billed, not the day the conversation started. */
  usedAt: string
  /** The reply's own usage: its requests at the model that answered it. */
  values: Pick<ChatUsageTotals, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'requests'>
}

/** What one model cost on one reply, so the page can slice by day, model, workspace or chat. */
export type ChatUsageEntry = {
  sessionId: string
  /** The reply's timestamp: when the usage was billed. */
  usedAt: string
  model: ChatModelRef
  providerName: string
  modelName: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
}

export type ChatUsageOverview = {
  sessions: ChatUsageOverviewSession[]
  entries: ChatUsageEntry[]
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
  | { type: 'subagents'; parentSessionId: string; subagents: ChatSubagentSummary[] }
  | { type: 'shared-notes'; sessionId: string; notes: SharedNote[] }
  | { type: 'shared-tasks'; sessionId: string; tasks: SharedTask[] }
  | { type: 'shared-board'; sessionId: string }
  | { type: 'containers'; containers: ChatContainer[] }

const isOptionalNumber = (value: unknown) => value === undefined || typeof value === 'number'
const isOptionalBoolean = (value: unknown) => value === undefined || typeof value === 'boolean'
const isOptionalString = (value: unknown) => value === undefined || typeof value === 'string'
const isPictureData = (value: unknown) =>
  value === undefined || (typeof value === 'string' && chatImageBytesOf(value) <= maxChatImageBytes)

const isValidPicture = (value: unknown): value is ChatPicture =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.mimeType === 'string' &&
  isPictureData(value.data)

const isValidSource = (value: unknown): value is ChatSource =>
  isRecord(value) &&
  typeof value.title === 'string' &&
  typeof value.url === 'string' &&
  isOptionalString(value.snippet) &&
  isOptionalString(value.publishedAt)

const isValidFileChange = (value: unknown): value is ChatFileChange =>
  isRecord(value) &&
  typeof value.path === 'string' &&
  (value.status === 'created' || value.status === 'modified' || value.status === 'deleted') &&
  isOptionalNumber(value.added) &&
  isOptionalNumber(value.removed)

const nestedCallStatuses = new Set(['running', 'ok', 'error', 'denied', 'cancelled'])

const isValidNestedCall = (value: unknown): value is ChatNestedCall =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.name === 'string' &&
  typeof value.args === 'string' &&
  typeof value.status === 'string' &&
  nestedCallStatuses.has(value.status) &&
  isOptionalNumber(value.durationMs) &&
  (value.subject === undefined || isRecord(value.subject))

const isValidSuggestion = (value: unknown): value is ChatSuggestion =>
  isRecord(value) && typeof value.label === 'string' && typeof value.text === 'string'

const isValidToolEnvironment = (value: unknown): value is ChatToolEnvironment => {
  if (!isRecord(value) || typeof value.cwd !== 'string') {
    return false
  }

  if (value.kind === 'local') {
    return value.platform === 'win32' || value.platform === 'darwin' || value.platform === 'linux'
  }

  if (value.kind === 'wsl') {
    return typeof value.distro === 'string'
  }

  if (value.kind === 'ssh') {
    return typeof value.hostLabel === 'string'
  }

  if (value.kind === 'codespace') {
    return typeof value.name === 'string'
  }

  return false
}

const isValidPromptImage = (value: unknown) =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.type === 'image' &&
  typeof value.mimeType === 'string' &&
  isPictureData(value.data) &&
  isOptionalString(value.name)

const isValidSessionRefPart = (value: unknown) =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.type === 'session-ref' &&
  typeof value.sessionId === 'string' &&
  typeof value.title === 'string'

const isValidAgentRefPart = (value: unknown) =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.type === 'agent-ref' &&
  isEntityId(value.agentId) &&
  typeof value.name === 'string'

const isValidTranslation = (value: unknown) =>
  isRecord(value) &&
  typeof value.key === 'string' &&
  (value.params === undefined ||
    (isRecord(value.params) &&
      Object.values(value.params).every((item) => typeof item === 'string')))

const dropDisplayField = (value: Record<string, unknown>, field: string): ChatPart => {
  const copy = { ...value }
  delete copy[field]

  return copy as ChatPart
}

const parseToolPart = (value: Record<string, unknown>): ChatPart | undefined => {
  if (
    typeof value.name !== 'string' ||
    typeof value.input !== 'string' ||
    !isOptionalString(value.output) ||
    !isOptionalBoolean(value.isError) ||
    !isOptionalNumber(value.durationMs)
  ) {
    return undefined
  }

  if (
    value.images !== undefined &&
    (!Array.isArray(value.images) || !value.images.every(isValidPicture))
  ) {
    return undefined
  }

  if (
    value.sources !== undefined &&
    (!Array.isArray(value.sources) || !value.sources.every(isValidSource))
  ) {
    return undefined
  }

  if (
    value.calls !== undefined &&
    (!Array.isArray(value.calls) || !value.calls.every(isValidNestedCall))
  ) {
    return undefined
  }

  let next: Record<string, unknown> | undefined

  if (value.childSessionId !== undefined && typeof value.childSessionId !== 'string') {
    next = { ...value }
    delete next.childSessionId
  }

  if (value.environment !== undefined && !isValidToolEnvironment(value.environment)) {
    next ??= { ...value }
    delete next.environment
  }

  return (next ?? value) as ChatPart
}

/** Fast structural validator preserving loose extra fields and display-only fallback semantics. */
const parseChatPart = (value: unknown): ChatPart | undefined => {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.type !== 'string') {
    return undefined
  }

  switch (value.type) {
    case 'text':
      if (typeof value.text !== 'string') {
        return undefined
      }

      if (value.displayText !== undefined && typeof value.displayText !== 'string') {
        return dropDisplayField(value, 'displayText')
      }

      return value as ChatPart

    case 'thinking':
      return typeof value.text === 'string' &&
        isOptionalNumber(value.durationMs) &&
        isOptionalBoolean(value.redacted)
        ? (value as ChatPart)
        : undefined

    case 'tool':
      return parseToolPart(value)

    case 'image':
      return typeof value.mimeType === 'string' &&
        isPictureData(value.data) &&
        isOptionalString(value.name)
        ? (value as ChatPart)
        : undefined

    case 'session-ref':
      return typeof value.sessionId === 'string' && typeof value.title === 'string'
        ? (value as ChatPart)
        : undefined

    case 'agent-ref':
      return isValidAgentRefPart(value) ? (value as ChatPart) : undefined

    case 'prompt':
      if (typeof value.text !== 'string') {
        return undefined
      }

      if (
        value.images !== undefined &&
        (!Array.isArray(value.images) || !value.images.every(isValidPromptImage))
      ) {
        return undefined
      }

      if (
        value.sessionRefs !== undefined &&
        (!Array.isArray(value.sessionRefs) || !value.sessionRefs.every(isValidSessionRefPart))
      ) {
        return undefined
      }

      if (
        value.agentRefs !== undefined &&
        (!Array.isArray(value.agentRefs) || !value.agentRefs.every(isValidAgentRefPart))
      ) {
        return undefined
      }

      if (value.display !== undefined && typeof value.display !== 'string') {
        return dropDisplayField(value, 'display')
      }

      return value as ChatPart

    case 'output-image':
      return typeof value.mimeType === 'string' && isPictureData(value.data)
        ? (value as ChatPart)
        : undefined

    case 'notice':
      if (value.code === 'imageOmitted') {
        return typeof value.count === 'number' ? (value as ChatPart) : undefined
      }

      if (value.code === 'hookMessage' && typeof value.message === 'string') {
        if (value.translation !== undefined && !isValidTranslation(value.translation)) {
          return dropDisplayField(value, 'translation')
        }

        return value as ChatPart
      }

      return undefined

    case 'tools':
      return (value.declarations === undefined || Array.isArray(value.declarations)) &&
        isOptionalNumber(value.tokens)
        ? (value as ChatPart)
        : undefined

    case 'suggestions':
      return Array.isArray(value.items) && value.items.every(isValidSuggestion)
        ? (value as ChatPart)
        : undefined

    case 'changes':
      return typeof value.seq === 'number' &&
        Array.isArray(value.files) &&
        value.files.every(isValidFileChange)
        ? (value as ChatPart)
        : undefined

    case 'wakeup':
      return value as ChatPart

    default:
      return undefined
  }
}

export const isWakeupMessage = (message: Pick<ChatMessage, 'parts'>): boolean =>
  Boolean(message.parts?.some((part) => part.type === 'wakeup'))

export const parseChatParts = (value: unknown): ChatPart[] | undefined => {
  if (typeof value !== 'string' || !value) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(value)

    if (!Array.isArray(parsed)) {
      return undefined
    }

    return parsed.flatMap((entry) => {
      const part = parseChatPart(entry)

      return part ? [part] : []
    })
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
    ...(typeof value.usedAt === 'string' && value.usedAt ? { usedAt: value.usedAt } : {}),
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
