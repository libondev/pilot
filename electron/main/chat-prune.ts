import type { ChatMessage } from '../../shared/chat/chat.js'
import type { Message } from '@earendil-works/pi-ai'
import { estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate'

/**
 * How a tool result is framed in the transcript, and how the bulk of an old one is dropped to stay in
 * the window. Kept apart from the compaction engine so the sub-agent, which never compacts, does not
 * depend on the whole of it.
 */

/** Says where the output starts and that no new message follows it, which the framing depends on. */
export const toolResultText = (name: string, output: string) =>
  [`[${name} output]`, output, '[/end of tool output — the user has not sent a new message]'].join(
    '\n',
  )

// --- tool output capping -------------------------------------------------------------------------

/**
 * Hard ceiling for any tool result entering the transcript, main conversation or sub-agent. Capped
 * once on arrival so old messages never have to be edited later, which would break prefix caching.
 */
export const maxToolResultChars = 50_000
const capHeadShare = 0.6

/** Side runs have a short lifespan and narrow goal, so a tighter per-result cap keeps them fast. */
export const maxSubagentToolResultChars = 16_000

/**
 * Cuts an oversized result once, at a code-point boundary, keeping both ends and reporting how much
 * went. A short result returns as-is.
 */
export const capToolOutput = (text: string, limit = maxToolResultChars) => {
  const chars = Array.from(text)

  if (chars.length <= limit) {
    return text
  }

  const head = Math.floor(limit * capHeadShare)
  const tail = limit - head
  const removed = chars.length - limit

  return [
    chars.slice(0, head).join(''),
    `…[${removed} characters omitted from the middle of this output]…`,
    chars.slice(-tail).join(''),
  ].join('\n\n')
}

// --- tool output pruning -------------------------------------------------------------------------

/** Outputs shorter than this are not worth shortening: the note costs more than it saves. */
const pruneMinChars = 500

/** Kept at each end of a pruned output: the start names the file or the command, the end holds the error. */
const pruneHeadChars = 1000
const pruneTailChars = 400

/** How many of the newest turns keep their tool output in full. */
export const keepToolTurns = 2

/**
 * A side agent has one task and many rounds, so it never reaches `keepToolTurns`: its newest results
 * are the ones it is about to reason about, and it keeps this many of those in full instead.
 */
const keepToolResults = 2

/** An output with no text at all — pictures, say — has nothing to keep. */
const prunedToolOutput =
  '[tool output omitted to save context — call the tool again if you need it]'

/**
 * The ends of an old output, with a note saying how much went: the model has to know the copy is
 * incomplete, or it reads a cut file as the whole file. A function of the text alone, so a replay of
 * the same row writes the same bytes.
 */
export const prunedToolOutputOf = (text: string) => {
  const chars = Array.from(text)

  if (chars.length === 0) {
    return prunedToolOutput
  }

  if (chars.length <= pruneHeadChars + pruneTailChars) {
    return text
  }

  const removed = chars.length - pruneHeadChars - pruneTailChars

  return [
    chars.slice(0, pruneHeadChars).join(''),
    `…[${removed} characters omitted to save context — call the tool again if you need it]…`,
    chars.slice(-pruneTailChars).join(''),
  ].join('\n\n')
}

type PrunedContext = {
  messages: Message[]
  /** What the shortened copies took out, by the same estimate the budget uses. */
  saved: number
}

/**
 * The run stores this rather than working it out per turn: a boundary that follows the newest turns
 * moves on every request, and every request then differs from the last one somewhere in the middle of
 * the prompt, which is where a provider's cached prefix ends.
 */
export const pruneBoundaryOf = (messages: readonly ChatMessage[], keepTurns: number) => {
  const prompts = messages.flatMap((message, index) => (message.role === 'user' ? [index] : []))

  if (prompts.length <= keepTurns) {
    return 0
  }

  return messages[prompts[prompts.length - keepTurns] - 1].seq
}

/**
 * The first index a pruned history keeps in full: the first message of the newest kept turn, or, in a
 * history too short for that — a side agent's one task and many rounds — of the newest kept results.
 * 0 keeps everything.
 */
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

/**
 * The calls stay, so the transcript keeps its shape and the model still knows what it ran. Deterministic
 * for a given history, so a provider's cached prefix changes at most once per turn.
 */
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
