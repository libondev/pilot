import type { ChatMessage, ChatPromptInfo, ChatUsageContext } from '../../../shared/chat/chat.js'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'

/** The kinds drawn inside a bar, bottom to top. */
export const COMPOSITION_KINDS = ['prompts', 'replies', 'thinking', 'toolCalls'] as const

export type CompositionKind = (typeof COMPOSITION_KINDS)[number]

/** The legend order, the context share included; its tokens sit on no bar. */
export const COMPOSITION_SEGMENTS = [...COMPOSITION_KINDS, 'context'] as const

export type CompositionSegment = (typeof COMPOSITION_SEGMENTS)[number]

/** Same list order and colors as pxd's PContextUsage segments. */
export const COMPOSITION_COLORS: Record<CompositionSegment, string> = {
  prompts: 'var(--color-gray-600)',
  replies: 'var(--color-red-600)',
  thinking: 'var(--color-blue-600)',
  toolCalls: 'var(--color-teal-700)',
  context: 'var(--color-amber-700)',
}

export type CompositionColumn = {
  id: string
  role: ChatMessage['role']
  seq: number
  values: Record<CompositionKind, number>
  total: number
  failedTools: number
}

export type SessionComposition = {
  columns: CompositionColumn[]
  totals: Record<CompositionSegment, number>
  failedTools: number
}

const emptyValues = (): Record<CompositionKind, number> => ({
  prompts: 0,
  replies: 0,
  thinking: 0,
  toolCalls: 0,
})

const columnOf = (message: ChatMessage): CompositionColumn => {
  const column: CompositionColumn = {
    id: message.id,
    role: message.role,
    seq: message.seq,
    values: emptyValues(),
    total: 0,
    failedTools: 0,
  }

  for (const part of message.parts ?? []) {
    if (part.type === 'text') {
      column.values[message.role === 'user' ? 'prompts' : 'replies'] += estimateTextTokens(part.text)
    } else if (part.type === 'session-ref') {
      column.values.prompts += estimateTextTokens(part.title)
    } else if (part.type === 'prompt') {
      column.values.prompts += estimateTextTokens(part.text)
    } else if (message.role === 'assistant' && part.type === 'thinking') {
      column.values.thinking += estimateTextTokens(part.text)
    } else if (message.role === 'assistant' && part.type === 'tool') {
      column.values.toolCalls +=
        estimateTextTokens(part.name) +
        estimateTextTokens(part.input) +
        (part.output ? estimateTextTokens(part.output) : 0)

      if (part.isError === true) {
        column.failedTools += 1
      }
    }
  }

  for (const kind of COMPOSITION_KINDS) {
    column.total += column.values[kind]
  }

  return column
}

/** One bar per message, in the order the model read them. */
export const sessionComposition = (
  messages: readonly ChatMessage[],
  contextTokens = 0,
): SessionComposition => {
  const columns = [...messages].sort((a, b) => a.seq - b.seq).map(columnOf)
  const totals: Record<CompositionSegment, number> = { ...emptyValues(), context: contextTokens }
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
