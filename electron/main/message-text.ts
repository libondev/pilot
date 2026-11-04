import type { AssistantMessage } from '@earendil-works/pi-ai'

/**
 * The visible text of a reply: thinking and tool calls are not part of it. `separator` is what a
 * caller pasting the text somewhere else wants between two adjacent blocks.
 */
export const textOf = (message: AssistantMessage, separator = '') =>
  message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(separator)
