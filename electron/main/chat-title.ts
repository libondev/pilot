import type {
  Api,
  AssistantMessage,
  Context,
  Model,
  Models,
  UserMessage,
} from '@earendil-works/pi-ai'
import { titleFromReply } from '../../shared/chat/chat-title.js'
import { textOf } from './chat-compaction.js'
import { logError } from './log.js'
import { providerFetch } from './provider-fetch.js'

const promptLength = 1200
const replyLength = 600
const timeoutMs = 20_000
const titleTokens = 20

const instruction = (prompt: string, reply: string) =>
  [
    'Write a title for the conversation below.',
    '- 2 to 5 words, at most 20 tokens.',
    '- Use the language the user wrote in.',
    '- Name the subject; no "question", "help" or other message-type words.',
    '- Plain text only: no quotes, markdown or closing punctuation.',
    '- Reply with the title alone.',
    '',
    '<user>',
    prompt.slice(0, promptLength),
    '</user>',
    ...(reply ? ['', '<assistant>', reply.slice(0, replyLength), '</assistant>'] : []),
  ].join('\n')

/** One throwaway request: nothing it says is stored, and its failure only costs a better title. */
export const requestChatTitle = async (input: {
  models: Models
  model: Model<Api>
  prompt: string
  reply: string
}): Promise<string | undefined> => {
  const message: UserMessage = {
    role: 'user',
    content: instruction(input.prompt, input.reply),
    timestamp: Date.now(),
  }
  const context: Context = {
    systemPrompt: 'You name conversations. Reply with the title only.',
    messages: [message],
  }
  let final: AssistantMessage | undefined

  try {
    const stream = input.models.streamSimple(input.model, context, {
      maxTokens: Math.min(titleTokens, input.model.maxTokens),
      fetch: providerFetch,
      signal: AbortSignal.timeout(timeoutMs),
    })

    for await (const event of stream) {
      if (event.type === 'done') {
        final = event.message
      } else if (event.type === 'error') {
        final = event.error
      }
    }

    if (!final) {
      final = await stream.result()
    }
  } catch (error) {
    logError('chat', 'failed to name the conversation', error)

    return undefined
  }

  if (!final || final.stopReason === 'error') {
    return undefined
  }

  return titleFromReply(textOf(final)) || undefined
}
