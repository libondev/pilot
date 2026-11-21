import type { ModelCostRates } from '../providers/model-catalog.js'
import type { Tool } from '@earendil-works/pi-ai'
import { isRecord } from '../core/guards.js'

/**
 * Session ids become database keys and were file names before that, so nothing is looked up before
 * it matches. A UUID also keeps a value from being used as a path.
 */
export const chatSessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The extension a workspace is imported from, which is what a dropped file is judged by. */
const workspaceFileSuffix = /\.code-workspace$/i

export const isWorkspaceFile = (path: string) => workspaceFileSuffix.test(path)

/** One path a container covers. A `.code-workspace` may list several. */
export type WorkspaceRoot = {
  path: string
  /** The label the workspace file gives this folder, null when it has none. */
  name: string | null
}

export type ChatModelRef = {
  providerId: string
  modelId: string
}

/** One model picked from the catalog, encoded as the string a settings value can carry. */
export const modelValueOf = (model: ChatModelRef | null | undefined) =>
  model ? `${model.providerId}/${model.modelId}` : ''

/**
 * Reads that string back. The provider id is a slug, so the first slash is the boundary and a model
 * id that carries slashes of its own — "anthropic/claude-sonnet-4.5" — survives the split.
 */
export const parseModelValue = (value: unknown): ChatModelRef | null => {
  if (typeof value !== 'string') {
    return null
  }

  const slash = value.indexOf('/')

  return slash > 0 && slash < value.length - 1
    ? { providerId: value.slice(0, slash), modelId: value.slice(slash + 1) }
    : null
}

/** Whether two references name the same model, whatever else the caller's row carries. */
export const sameModel = (left: ChatModelRef, right: ChatModelRef) =>
  left.providerId === right.providerId && left.modelId === right.modelId

export type ChatContainerKind = 'default' | 'folder' | 'workspace' | 'agent'

/** Built in and never removed, so a conversation always has somewhere to land. */
export const defaultChatContainerId = '00000000-0000-0000-0000-000000000000'

/**
 * What a conversation is filed under. A folder and a `.code-workspace` file are both workspaces; an
 * agent is one too once agents exist. The conversation only stores `containerId`, so a new kind of
 * container never changes the conversation shape.
 */
export type ChatContainer = {
  id: string
  kind: ChatContainerKind
  name: string
  /**
   * Absolute paths: one for a folder, one per entry in a `.code-workspace` file. The first is the
   * working directory used when several roots have to be reduced to one.
   */
  roots: WorkspaceRoot[]
  /** The `.code-workspace` file this was opened from, null for the other kinds. */
  file: string | null
  /**
   * Per-container artwork: a data URL, an absolute file path or an icon name. Null keeps the icon of
   * the container's kind. Nothing renders this yet; agents are the first that will set it.
   */
  icon: string | null
  createdAt: string
  /** A root is missing on disk. Its conversations stay readable: the messages live in the database. */
  available: boolean
}

export type ChatRole = 'user' | 'assistant'

/**
 * How hard the model is asked to think, in scale order. `off` is offered only for a model that says
 * it can be switched off, and every tier above `medium` only for a model that declares it: an
 * endpoint that cannot express a tier rejects it or ignores it silently. A model that spells a tier
 * differently renames it with `thinkingLevelAliases` instead of adding one here.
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
 * What a conversation remembers as its effort: a stop above, or `default`, which asks for none — the
 * request carries no level at all, so the endpoint keeps whatever it presets. `default` is kept out
 * of `chatThinkingLevels` on purpose: that list is a scale, ordered for clamping and used as the
 * index a provider's per-level request parameters are stored under, and `default` is neither above
 * nor below a stop and has no parameters of its own.
 */
export const chatEffortLevels = ['default', ...chatThinkingLevels] as const

export type ChatEffortLevel = (typeof chatEffortLevels)[number]

/**
 * What a conversation asks for before anyone moves the slider: nothing at all, so the endpoint's own
 * preset stands.
 */
export const defaultChatEffort: ChatEffortLevel = 'default'

export const isChatEffortLevel = (value: unknown): value is ChatEffortLevel =>
  typeof value === 'string' && (chatEffortLevels as readonly string[]).includes(value)

/**
 * The stops a model can declare in its settings, `off` included: `off` is what says the endpoint
 * accepts being switched off at all, and the tiers after it are how hard the model is asked to
 * think. An empty declaration is a model that cannot think.
 */
export const modelThinkingLevels: readonly ChatThinkingLevel[] = chatThinkingLevels

/**
 * The declaration a freshly added model gets: modern endpoints all think, and off/low/high/max is
 * what a typical one accepts.
 */
export const defaultModelThinkingLevels = ['off', 'low', 'high', 'max'] as const

/**
 * The name a model gives a stop it declared. A level absent here shows its own id, capitalised by the
 * view, so a model that only cares about renaming its top tier says nothing about the ones below.
 */
export type ChatThinkingLabels = Partial<Record<ChatThinkingLevel, string>>

/** The level actually used when a stored one is not on a model's list: the nearest at-or-above it, else the ceiling. */
export const clampThinkingLevel = (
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

/**
 * The effort a request is actually made at once a model's list is known. `default` comes back
 * untouched — it names the endpoint's own preset, so there is no stop to clamp it to — while a
 * stored stop narrows to the nearest one the model declares.
 */
export const clampEffortLevel = (
  level: ChatEffortLevel,
  levels: readonly ChatThinkingLevel[],
): ChatEffortLevel => (level === 'default' ? level : clampThinkingLevel(level, levels))

/**
 * Where the prompt tokens went. `systemPrompt` and `tools` are estimates of the fixed part every
 * request pays, and `skills` is the slice of the prompt text that lists the skills — part of
 * `systemPrompt`'s text, shown on its own. `messages` is the measured prompt minus them, so the four
 * add up to the exact number of prompt tokens the provider reported.
 */
export type ChatUsageContext = {
  systemPrompt: number
  skills: number
  tools: number
  messages: number
}

/**
 * Totals of every request one reply made. A reply that runs tools asks the model several times, and
 * `ChatUsage` itself describes only the last request — the one the context ended on.
 */
export type ChatUsageTotals = {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
  /** The same split as `ChatUsage.context`, summed the same way: one fixed part per request. */
  context?: ChatUsageContext
  /** Each request on its own, oldest first; absent on rows stored before the split was kept. */
  requests?: readonly ChatUsageRequest[]
}

/** One request a reply made, in the order it was sent. */
export type ChatUsageRequest = {
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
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

/**
 * One question a run asks the user. The shape is pxd's `QuestionnaireQuestion`, so the renderer
 * hands it to the component untouched: the component keys its answers by `header`, and so does the
 * tool result the model reads.
 */
export type ChatQuestion = {
  header: string
  question: string
  multiSelect: boolean
  allowFreeformInput: boolean
  options: { label: string; description: string }[]
}

/** One answer as the component reports it: what was picked, what was typed, or that it was skipped. */
export type ChatAnswer = {
  selected: string[]
  freeText: string | null
  skipped: boolean
}

/** Answers keyed by the question's `header`. */
export type ChatAnswers = Record<string, ChatAnswer>

/**
 * The questionnaire a run is blocked on. `requestId` names the answer's recipient, so a submit from
 * a form that is no longer on screen cannot finish a question the model has already moved past.
 */
export type ChatQuestionnaire = {
  requestId: string
  questions: ChatQuestion[]
}

/**
 * An image travelling into a message: base64 without the `data:` prefix, which is the shape every
 * provider adapter takes.
 */
export type ChatImage = {
  data: string
  mimeType: string
  /** The file it came from, when there was one: it is what a thumbnail tooltip and a dump name. */
  name?: string
}

/** A picture waiting in the composer; the id names its file on disk and its part once sent. */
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

/** The extension a picture of each type is written with; `satisfies` keeps the list complete. */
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

/** Decoded size of a base64 image, without decoding it. */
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

/**
 * One file a turn changed, as the reply's own summary lists it. Only paths travel: the content behind
 * a diff is read back from the turn's checkpoint when somebody asks for it.
 */
export type ChatFileChange = {
  /** Absolute, so the panel can open it and a diff can read it without the workspace in hand. */
  path: string
  status: 'created' | 'modified' | 'deleted'
  /** Lines added and removed, absent when the content was too large to compare. */
  added?: number
  removed?: number
  /** Git reported this file rather than a file tool: a shell command, a formatter or a script. */
  fromGit?: boolean
  /**
   * The file was clean when the turn started, so `HEAD` is exactly the turn's starting point and the
   * diff can be read from git. Absent when it was already dirty: only its current state is meaningful.
   */
  fromHead?: boolean
}

/**
 * One call a tool's script made. Display only: it rides with the parent's part so a long script is
 * not one silent step, and it is never replayed to the model — the script's output is what reached
 * the context.
 */
export type ChatNestedCall = {
  id: string
  name: string
  /** Compressed arguments, truncated for display. */
  args: string
  status: 'running' | 'ok' | 'error' | 'denied' | 'cancelled'
  durationMs?: number
}

/** One run can hold several of these in order: a reply may think, answer, call a tool and answer again. */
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
      /** Anthropic's opaque signature, required to send the block back; absent on older rows. */
      signature?: string
      /** True when safety filtering replaced the content with an encrypted payload. */
      redacted?: boolean
    }
  | {
      /** The provider's tool call id, which is what a replayed transcript must name. */
      id: string
      type: 'tool'
      name: string
      /** Arguments as the model sent them, pretty-printed; parsed again when the turn is replayed. */
      input: string
      /** Absent while the call is still running. */
      output?: string
      isError?: boolean
      /** How long the tool took to run; absent while it runs and for parts stored before this was tracked. */
      durationMs?: number
      /** Images the call returned (`read` on a png); replayed as blocks on the tool result. */
      images?: ChatPicture[]
      /**
       * Pages a web tool found, kept beside the text output so the renderer can draw cards. Only a
       * display aid: the model reads `output`, and the transcript never replays these.
       */
      sources?: ChatSource[]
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
      /**
       * Something the run has to say about the reply itself rather than about the answer — a picture it
       * could not keep. Never replayed: the model has nothing to add to it.
       */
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
      /**
       * Tool declarations the model learned mid-conversation, from a `tool_search` that loaded them.
       * They travel in the transcript rather than as a wider `tools` list: that list is part of the
       * cached prefix, so growing it would throw the prefix away on the following turn, and a stored
       * transcript that names them is what lets a later run send the same bytes instead.
       */
      id: string
      type: 'tools'
      declarations: Tool[]
    }
  | {
      /**
       * The per-turn reminder a prompt was sent with, from before it was stored inside the prompt's own
       * transcript. Written by nothing any more; read only by the fallback for those older rows.
       */
      id: string
      type: 'context'
      text: string
    }
  | {
      /** Follow-ups for a finished reply; written after the run, never replayed to the model. */
      id: string
      type: 'suggestions'
      items: ChatSuggestion[]
    }
  | {
      /**
       * What the turn changed on disk, written after the run like the follow-ups and never replayed:
       * a summary of the work, not part of the answer.
       */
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
 * Drops the bytes of every picture a part carries. This is both what the renderer is sent and what
 * the parts column stores: the bytes live in `message_images`, read back by message and part id.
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

/** The images a message carries, in the order they were attached. */
export const imagesOf = (message: ChatMessage): ChatImagePart[] =>
  (message.parts ?? []).filter((part): part is ChatImagePart => part.type === 'image')

/** The pictures a reply returned, which the next prompt sends back so the model can edit its own output. */
export const outputImagePartsOf = (message: ChatMessage): ChatOutputImagePart[] =>
  (message.parts ?? []).filter((part): part is ChatOutputImagePart => part.type === 'output-image')

/** A prompt as the reader sees it: the command shorthand when there is one, else the sent text. */
export const promptTextOf = (message: ChatMessage) => message.display ?? message.content

export type ChatMessage = {
  id: string
  role: ChatRole
  /**
   * Position in the conversation, assigned by the store. The compaction point names one of these, so
   * the model context is every message above it while the UI keeps reading all of them.
   */
  seq: number
  /** Concatenated text parts; the only content of a reply stored before parts existed. */
  content: string
  /**
   * The prompt as the reader wrote it, when it is not what the model was sent: a `/` command keeps
   * `/name args` on screen while `content` and the transcript carry its expansion. Absent otherwise.
   */
  display?: string
  createdAt: string
  /** An assistant turn's steps, or a prompt's images; absent on rows from before parts. */
  parts?: ChatPart[]
  /** A localized coded error string, set when this assistant turn failed. */
  error?: string
  usage?: ChatUsage
  model?: ChatModelRef
  /**
   * The whole turn: from the prompt this reply answers to the end of its last request. Includes the
   * wait for the first token, every request the turn made and every tool call in between. Rows
   * written before this clock existed hold their last request alone.
   */
  durationMs?: number
  /**
   * Time spent generating the reply, summed over every request it made: text, thinking and tool-call
   * arguments, with the gaps between blocks and the waits between requests left out. It divides
   * `usage.totals.output`, since that output was written across those same requests.
   */
  decodeMs?: number
  /** The run's first request going out to its first output: the wait before the model says anything. */
  ttftMs?: number
  /**
   * The process died while this reply was streaming. `content` is whatever the last snapshot
   * captured, which may be empty, and the turn is never replayed to the model as a finished answer.
   */
  interrupted?: boolean
  /** The user stopped the run: `content` is what had streamed by then, and may be empty. */
  stopped?: boolean
  /** Which answer to its prompt this reply is, from 0; only replies have versions. */
  variantIndex?: number
  /** How many answers to that prompt exist, selected one included. */
  variantCount?: number
}

/**
 * The prompt a request paid for: fresh tokens plus what it read from and wrote to the cache. pi's
 * adapters keep the three disjoint, so their sum is the whole prompt.
 */
export const promptTokensOf = (usage: Pick<ChatUsage, 'input' | 'cacheRead' | 'cacheWrite'>) =>
  usage.input + usage.cacheRead + usage.cacheWrite

/**
 * Every token the reply was billed for: the prompt of every request it made, plus what it wrote.
 * Rows stored before the rounds were summed fall back to their own last request. `totalTokens` is
 * normalised differently per adapter, so the parts are added instead.
 */
export const totalTokensOf = (message: ChatMessage) => {
  const totals = message.usage?.totals ?? message.usage

  return totals ? promptTokensOf(totals) + totals.output : 0
}

/**
 * What a token count costs at the rates a model publishes, in USD. The four parts are disjoint, as
 * pi's adapters report them, so they are added rather than adjusted for one another.
 */
export const usageCostOf = (
  usage: Pick<ChatUsage, 'input' | 'output' | 'cacheRead' | 'cacheWrite'> | undefined,
  cost: ModelCostRates,
) =>
  usage
    ? (usage.input * cost.input +
        usage.output * cost.output +
        usage.cacheRead * cost.cacheRead +
        usage.cacheWrite * cost.cacheWrite) /
      1_000_000
    : 0

/**
 * Output tokens per second over the whole answer: what every request wrote over the time they spent
 * writing it. Undefined without a recorded generation time, which is also when a rate says nothing.
 */
export const outputRateOf = (message: ChatMessage) => {
  const output = message.usage?.totals?.output ?? message.usage?.output

  return output && message.decodeMs ? output / (message.decodeMs / 1000) : undefined
}

const chatTodoStatuses = ['pending', 'in_progress', 'completed', 'canceled'] as const

export type ChatTodoStatus = (typeof chatTodoStatuses)[number]

/**
 * One step of the plan a conversation is working through. The shape is pxd's `TodoOption` without
 * its interaction fields, so the renderer hands the list to `PTodoList` untouched.
 */
export type ChatTodo = {
  content: string
  description: string
  status: ChatTodoStatus
}

/**
 * The conversation's current compaction point. `summary` is stored without its fixed wrapper, which
 * the context builder adds back, so the bytes the model sees stay identical between requests.
 */
export type ChatContextCompaction = {
  summary: string
  /** Seq of the last stored message the summary covers. */
  compactedSeq: number
  /** When the summary was made; also the timestamp of the synthetic message it becomes. */
  compactedAt: string
  /** Estimated tokens of the whole effective context right after compaction. */
  estimatedTokens: number
}

/**
 * What a manual compaction did, so the window can tell a real summary from the two ways a no-op
 * happens: there is nothing above the newest turn to fold away, or a cut existed but the summary
 * would have cost more than it saved. A stop is its own answer, not a failure.
 */
export type ChatCompactionOutcome =
  | 'compacted'
  | 'nothing-to-cut'
  | 'not-worth-cutting'
  | 'cancelled'

export type ChatSession = {
  id: string
  containerId: string
  title: string
  createdAt: string
  updatedAt: string
  model: ChatModelRef
  /** Per conversation, because it changes the cost and latency of every request it is used for. */
  effort: ChatEffortLevel
  messages: ChatMessage[]
  /** Absent until the conversation has been compacted; the raw messages are kept either way. */
  compaction?: ChatContextCompaction
  /**
   * The plan the todoList tool maintains. It is kept on the session rather than in the run, so a
   * conversation reopened after an interruption still shows what the model had left to do.
   */
  todos: ChatTodo[]
}

/**
 * What the sidebar shows for a conversation. `aborted` is absent on purpose: a run the user stopped
 * is one they were watching, so it is stored as `read`.
 */
/** How a run ended. The `unread` flag is a separate fact: an outcome says nothing about whether the
 * reply was seen, and a run in flight is memory state that never reaches the database. */
export type ChatRunStatus = 'done' | 'error' | 'interrupted'

/**
 * What a run is parked on: an answer only the user can give. It is not an outcome — the run is still
 * in flight, its lease is held and it resumes when the answer lands — which is why it is reported
 * beside `running` rather than as a `ChatRunStatus`.
 */
export type ChatWaitingKind = 'approval' | 'question' | 'limit'

export type ChatSessionSummary = {
  id: string
  containerId: string
  title: string
  createdAt: string
  updatedAt: string
  model: ChatModelRef
  /** Hidden from the sidebar's main list, but still stored with all of its messages. */
  archived: boolean
  /** The last run's outcome; null before the conversation's first reply. */
  runStatus: ChatRunStatus | null
  /** A reply the user has not opened yet. */
  unread: boolean
  /**
   * A run is in flight right now. Read from the main process's in-flight map on each push, so a
   * crashed process cannot leave a stale "running" behind.
   */
  running: boolean
  /**
   * The answer the run is holding for. Memory state like `running`, read from the same pause the open
   * conversation is sent: a conversation the user is not looking at is exactly the one that has to
   * say it needs them, or it waits for an answer nobody knows is expected.
   */
  waiting: ChatWaitingKind | null
}

/**
 * A conversation's unsent text, or a New chat's box before its first message. The model is not
 * here: a New chat picks it from what is remembered, and a stored conversation keeps it on itself.
 */
export type ChatDraft = {
  id: string
  containerId: string
  /**
   * The box's mention HTML: the draft itself, chips included. The plain text is not stored beside
   * it, because it is what the markup converts to. Empty when the box is empty.
   */
  html: string
  createdAt: string
  updatedAt: string
}

/**
 * The conversation that is open in the renderer. `model` is null while the conversation is still a
 * draft: the model is picked before its first message, and only then does the session exist.
 */
/** Which budget a run ran out of when it paused to ask whether to keep calling tools. */
export type ChatLimitReason = 'rounds' | 'calls'

export type ChatLimitDecision = 'continue' | 'stop'

export type ChatLimitPause = {
  requestId: string
  reason: ChatLimitReason
  /** Rounds or calls the run has spent, and the budget it hit. */
  used: number
  limit: number
  /** How many more times the user may extend this run before it stops for good. */
  extensionsLeft: number
}

/** Why a tool call is asking before it runs. */
export type ChatApprovalReason = 'dangerous' | 'outside' | 'pilot-config' | 'default' | 'guarded'

export type ChatApprovalDecision = 'approved' | 'rejected'

/**
 * One tool call waiting for the user to allow or refuse it. `partId` names the tool part the ask
 * belongs to, so the card renders in its place. Same reasoning as `pause`: the state carries it, so
 * a window that reloads while the run is suspended still finds the card it is blocked on.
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

/** The run's slice of the state: everything that changes while a reply is being written. */
export type ChatRunState = {
  streaming: boolean
  /** A compaction is in flight; memory only, never stored. */
  compacting: boolean
  /** The reply row being written, so a reload can read its pictures by id. */
  replyId?: string
  /** What the run has produced so far; empty before it starts and after it settles. */
  parts: ChatPart[]
  /** Coded run-level failure, for the renderer's translator. */
  error?: string
  /** The question the run is parked on, kept here so a reload still finds it. */
  questionnaire?: ChatQuestionnaire
  /** The budget prompt the run is parked on. */
  pause?: ChatLimitPause
  /** The tool call the run is holding for approval. */
  approval?: ChatApprovalPause
}

/**
 * Where a stop lands. `now` aborts the request at once; `afterThinking` lets the thought being
 * written reach its end first — a block cut mid-thought has no signature, so no later request can
 * carry it back, while the tokens it already cost are still billed.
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
  /** Monotonic per conversation; orders a snapshot against the events sent while it was read. */
  revision: number
} & ChatRunState

/** What a rollback puts back: the conversation, the files, or both. */
export type ChatRollbackRestore = 'conversation' | 'code' | 'both'

export type ChatRollbackFile = {
  path: string
  action: 'restore' | 'delete'
  /** The file changed after the turn that snapshotted it, so restoring drops that work too. */
  conflict: boolean
}

/** What a rollback would do, read before the dialog opens so it can show the numbers. */
export type ChatRollbackPreview = {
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
   * The thinking stops the model offers in the chat, in scale order, `off` included when the model
   * accepts being switched off. Empty when the model cannot think, which hides the effort slider.
   */
  thinkingLevels: readonly ChatThinkingLevel[]
  /** Names the model gave its own stops; a level absent here reads with its built-in label. */
  thinkingLevelLabels: ChatThinkingLabels
  available: boolean
  /** Already defaulted in the main process, so the chat can report usage against it. */
  contextWindow: number
  /** Already defaulted in the main process, so the chat can size the compaction budget. */
  maxTokens: number
  /**
   * USD per million tokens as saved for the model. Absent means the user never priced it; the chat
   * then falls back to the catalog price when one is known.
   */
  cost?: ModelCostRates
}

/** Named apart from `shared/providers/model-catalog.ts`, which describes model *limits*, not choices. */
export type ChatModelCatalog = {
  models: ModelChoice[]
  error: string | null
}

export type ChatEvent =
  /** The durable half: title, model, effort, plan, compaction point. Carries no transcript. */
  | { type: 'session'; sessionId: string; revision: number; session: ChatSessionMeta }
  /** The transcript changed: a prompt appended, a reply finished, a cut, a fork. */
  | { type: 'messages'; sessionId: string; revision: number; ops: ChatMessageOp[] }
  /** The transient half: streaming, the reply row, its parts and the pause it is holding. */
  | { type: 'run'; sessionId: string; revision: number; run: ChatRunState }
  /** One chunk of text or thinking, appended to the part it names. */
  | { type: 'delta'; sessionId: string; revision: number; partId: string; delta: string }
  /** A part that started or reached its final content; the renderer replaces the one with the same id. */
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
      (value.signature === undefined || typeof value.signature === 'string') &&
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
    return value.code === 'imageOmitted' && typeof value.count === 'number'
  }

  if (value.type === 'context') {
    return typeof value.text === 'string'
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
          (file.removed === undefined || typeof file.removed === 'number') &&
          (file.fromGit === undefined || typeof file.fromGit === 'boolean') &&
          (file.fromHead === undefined || typeof file.fromHead === 'boolean'),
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

/** Stored parts are JSON, so a hand-edited or truncated value has to fall back to the plain text. */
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

/** A stored plan is JSON too, and a value written by a newer build may carry more fields. */
const parseChatTodo = (value: unknown): ChatTodo | undefined => {
  if (!isRecord(value) || typeof value.content !== 'string' || !isChatTodoStatus(value.status)) {
    return undefined
  }

  return {
    content: value.content,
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
    !isCount(parsed.tools) ||
    !isCount(parsed.messages)
  ) {
    return undefined
  }

  return {
    systemPrompt: parsed.systemPrompt,
    // Rows written before the skills slice existed counted it inside systemPrompt
    skills: isCount(parsed.skills) ? parsed.skills : 0,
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
    !isCount(value.output)
  ) {
    return undefined
  }

  return {
    input: value.input,
    cacheRead: value.cacheRead,
    cacheWrite: value.cacheWrite,
    output: value.output,
    totalTokens: isCount(value.totalTokens)
      ? value.totalTokens
      : value.input + value.cacheRead + value.cacheWrite + value.output,
  }
}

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
    ...(context ? { context } : {}),
    ...(requests ? { requests } : {}),
  }
}
