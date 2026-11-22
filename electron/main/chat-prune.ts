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

// --- tool output pruning -------------------------------------------------------------------------

/** Outputs shorter than this are not worth a placeholder: the call costs more. */
const pruneMinChars = 500

/** How many of the newest turns keep their tool output in full. */
export const keepToolTurns = 2

/** What a pruned output is replaced with; a replay writes the same line for the same reason. */
export const prunedToolOutput =
  '[tool output omitted to save context — call the tool again if you need it]'

type PrunedContext = {
  messages: Message[]
  /** What the placeholders took out, by the same estimate the budget uses. */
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
 * The calls stay, so the transcript keeps its shape and the model still knows what it ran. Deterministic
 * for a given history, so a provider's cached prefix changes at most once per turn.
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
      content: [{ type: 'text', text: prunedToolOutput }],
    }
    saved += estimateMessageTokens(message) - estimateMessageTokens(pruned)

    return pruned
  })

  return { messages: next, saved }
}
