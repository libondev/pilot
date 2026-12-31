import type {
  ChatContextCompaction,
  ChatMessage,
  ChatPromptInfo,
  ChatUsageContext,
} from '../../../shared/chat/chat.js'
import type { Tool } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { chainTokensOf } from '../../../shared/chat/compaction-chain.js'

/** The kinds drawn inside a bar, bottom to top. */
export const COMPOSITION_KINDS = ['prompts', 'replies', 'thinking', 'toolCalls', 'system'] as const

export type CompositionKind = (typeof COMPOSITION_KINDS)[number]

/** Same list order and colors as pxd's PContextUsage segments. */
export const COMPOSITION_COLORS: Record<CompositionKind, string> = {
  prompts: 'var(--color-gray-600)',
  replies: 'var(--color-red-600)',
  thinking: 'var(--color-blue-600)',
  toolCalls: 'var(--color-teal-700)',
  system: 'var(--color-amber-700)',
}

/** The system messages a request carries outside the stored conversation. */
export type CompositionSystem = 'prompt' | 'compaction' | 'update'

export type CompositionColumn = {
  id: string
  /** 1-based position among the stored messages; absent on a system column. */
  index?: number
  /** Set when the column stands for a system message the conversation does not store as one. */
  system?: CompositionSystem
  values: Record<CompositionKind, number>
  total: number
  failedTools: number
}

type SessionComposition = {
  columns: CompositionColumn[]
  totals: Record<CompositionKind, number>
  failedTools: number
}

type CompositionInput = {
  messages: readonly ChatMessage[]
  /** The fixed system prompt, skills and declarations; measured when a reply reported them. */
  systemPromptTokens?: number
  /** The context update appended while the prompt inputs differ from what was frozen. */
  promptUpdate?: string | null
  /** The last message seq the conversation held when that update was rendered. */
  promptUpdateSeq?: number | null
  compaction?: ChatContextCompaction
}

const emptyValues = (): Record<CompositionKind, number> => ({
  prompts: 0,
  replies: 0,
  thinking: 0,
  toolCalls: 0,
  system: 0,
})

const totalOf = (values: Record<CompositionKind, number>) =>
  COMPOSITION_KINDS.reduce((sum, kind) => sum + values[kind], 0)

/** Mirrors pi-ai's own estimate of a system message's declarations. */
const declarationsTokens = (declarations: readonly Tool[] | undefined) =>
  declarations?.length ? estimateTextTokens(JSON.stringify(declarations)) : 0

const systemColumn = (id: string, system: CompositionSystem, tokens: number): CompositionColumn => {
  const values = emptyValues()
  values.system = tokens

  return { id, system, values, total: tokens, failedTools: 0 }
}

const columnOf = (message: ChatMessage, index: number): CompositionColumn => {
  const values = emptyValues()
  let failedTools = 0

  for (const part of message.parts ?? []) {
    if (part.type === 'text') {
      values[message.role === 'user' ? 'prompts' : 'replies'] += estimateTextTokens(part.text)
    } else if (part.type === 'session-ref') {
      values.prompts += estimateTextTokens(part.title)
    } else if (part.type === 'prompt') {
      values.prompts += estimateTextTokens(part.text)
    } else if (message.role === 'assistant' && part.type === 'thinking') {
      values.thinking += estimateTextTokens(part.text)
    } else if (message.role === 'assistant' && part.type === 'tool') {
      values.toolCalls +=
        estimateTextTokens(part.name) +
        estimateTextTokens(part.input) +
        (part.output ? estimateTextTokens(part.output) : 0)

      if (part.isError === true) {
        failedTools += 1
      }
    } else if (part.type === 'tools') {
      // The reply's transcript carries these declarations as a system message of its own.
      values.system += part.tokens ?? declarationsTokens(part.declarations)
    }
  }

  return { id: message.id, index, values, total: totalOf(values), failedTools }
}

/**
 * One bar per message in the order the model read them, with a column where the request carries a
 * system message of its own: the fixed prompt, the compaction summary and its declarations, the
 * appended prompt update.
 */
export const sessionComposition = (input: CompositionInput): SessionComposition => {
  const { compaction } = input
  const messages = [...input.messages].sort((a, b) => a.seq - b.seq)
  const columns = messages.map((message, position) => columnOf(message, position + 1))
  const promptTokens = input.systemPromptTokens ?? 0

  if (promptTokens > 0) {
    columns.unshift(systemColumn('system-prompt', 'prompt', promptTokens))
  }

  // The summary replaced every folded message, and its declarations keep the tools those had loaded.
  const lastSegment = compaction?.segments.at(-1)
  const summaryTokens = compaction
    ? chainTokensOf(compaction) +
      (lastSegment?.toolsTokens ?? declarationsTokens(lastSegment?.tools))
    : 0
  const boundary = compaction
    ? messages.findIndex((message) => message.seq > compaction.compactedSeq)
    : -1
  const at = boundary === -1 ? messages.length : boundary

  if (summaryTokens > 0) {
    const offset = promptTokens > 0 ? 1 : 0

    columns.splice(offset + at, 0, systemColumn('system-compaction', 'compaction', summaryTokens))
  }

  const updateTokens = input.promptUpdate ? estimateTextTokens(input.promptUpdate) : 0

  if (updateTokens > 0) {
    const update = systemColumn('system-update', 'update', updateTokens)
    const seq = input.promptUpdateSeq ?? null
    // The update rides the tail of every request after the turn that rendered it: the column sits
    // after the last message the conversation held at that point.
    const next = seq === null ? undefined : messages.find((message) => message.seq > seq)
    const position = next ? columns.findIndex((entry) => entry.id === next.id) : -1

    columns.splice(position === -1 ? columns.length : position, 0, update)
  }

  const totals = emptyValues()
  let failedTools = 0

  for (const column of columns) {
    for (const kind of COMPOSITION_KINDS) {
      totals[kind] += column.values[kind]
    }

    failedTools += column.failedTools
  }

  return { columns, totals, failedTools }
}

/** The fixed prompt part once, measured when a reply reported it, else estimated from the built prompt. */
export const contextTokensOf = (
  context: ChatUsageContext | undefined,
  prompt: ChatPromptInfo | undefined,
): number => {
  if (context) {
    return context.systemPrompt + context.skills + context.tools
  }

  if (!prompt) {
    return 0
  }

  const fixed =
    (prompt.systemPrompt ? estimateTextTokens(prompt.systemPrompt) : 0) +
    prompt.tools.reduce((sum, name) => sum + estimateTextTokens(name), 0)

  return fixed
}
