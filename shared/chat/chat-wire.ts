import type { ChatMessage, ChatPart } from './chat.js'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { partRefOf } from './chat.js'

/**
 * What the renderer is sent: the `tools` part keeps its declaration size as a token count instead of
 * carrying the whole schema list over IPC, which nothing on screen reads.
 */
export const wirePartOf = (part: ChatPart): ChatPart => {
  const ref = partRefOf(part)

  if (ref.type !== 'tools' || ref.declarations === undefined) {
    return ref
  }

  return {
    id: ref.id,
    type: 'tools',
    tokens: estimateTextTokens(JSON.stringify(ref.declarations)),
  }
}

export const wireMessageOf = (message: ChatMessage): ChatMessage =>
  message.parts ? { ...message, parts: message.parts.map(wirePartOf) } : message
