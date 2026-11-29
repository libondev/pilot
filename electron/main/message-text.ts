import type { AssistantMessage } from '@earendil-works/pi-ai'

/** Thinking and tool calls are not part of it. `separator` goes between two adjacent blocks. */
export const textOf = (message: AssistantMessage, separator = '') =>
  message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join(separator)
