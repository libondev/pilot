import type { ChatMessage } from '../../shared/chat/chat.js'
import type { Message } from '@earendil-works/pi-ai'
import { estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate'
import { capMiddleText } from '../../shared/core/text.js'

export const toolResultText = (name: string, output: string) =>
  [`[${name} output]`, output, '[/end of tool output — the user has not sent a new message]'].join(
    '\n',
  )

// --- tool output capping -------------------------------------------------------------------------

/** Capped once on arrival so older transcript messages never mutate and break prefix caching. */
export const maxToolResultChars = 50_000
const capHeadShare = 0.6

export const maxSubagentToolResultChars = 16_000

export const capToolOutput = (text: string, limit = maxToolResultChars) =>
  capMiddleText(
    text,
    limit,
    Math.floor(limit * capHeadShare),
    (removed) => `…[${removed} characters omitted from the middle of this output]…`,
  )

// --- tool output pruning -------------------------------------------------------------------------

const pruneMinChars = 500
const pruneHeadChars = 1000
const pruneTailChars = 400
export const keepToolTurns = 2
const keepToolResults = 2

const prunedToolOutput =
  '[tool output omitted to save context — call the tool again if you need it]'

/** Deterministic pure function of text so replaying a row emits identical bytes for prefix caching. */
export const prunedToolOutputOf = (text: string) => {
  if (text.length === 0) {
    return prunedToolOutput
  }

  return capMiddleText(
    text,
    pruneHeadChars + pruneTailChars,
    pruneHeadChars,
    (removed) =>
      `…[${removed} characters omitted to save context — call the tool again if you need it]…`,
  )
}

type PrunedContext = {
  messages: Message[]
  saved: number
}

/** Stored rather than recomputed per turn so the cached prefix boundary stays fixed across rounds. */
export const pruneBoundaryOf = (messages: readonly ChatMessage[], keepTurns: number) => {
  const prompts = messages.flatMap((message, index) => (message.role === 'user' ? [index] : []))

  if (prompts.length <= keepTurns) {
    return 0
  }

  return messages[prompts[prompts.length - keepTurns] - 1].seq
}

const pruneFromOf = (messages: readonly Message[], keepTurns: number) => {
  const starts = messages.flatMap((message, index) => (message.role === 'user' ? [index] : []))

  if (starts.length > keepTurns) {
    return starts[starts.length - keepTurns]
  }

  const results = messages.flatMap((message, index) =>
    message.role === 'toolResult' ? [index] : [],
  )

  return results.length > keepToolResults ? results[results.length - keepToolResults] : 0
}

export const pruneToolResults = (
  messages: readonly Message[],
  keepTurns = keepToolTurns,
): PrunedContext => {
  const from = pruneFromOf(messages, keepTurns)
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

    const kept = prunedToolOutputOf(text)

    if (kept === text) {
      return message
    }

    const pruned: Message = {
      ...message,
      content: [{ type: 'text', text: kept }],
    }
    saved += estimateMessageTokens(message) - estimateMessageTokens(pruned)

    return pruned
  })

  return { messages: next, saved }
}
