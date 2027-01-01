import type { ChatUsageRequest } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { contentText } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { clipTitle, titleFromPrompt } from '../../shared/chat/chat-title.js'
import { messageOf } from '../../shared/core/guards.js'
import {
  lowestThinkingRequest,
  modelRetryOptions,
  providerHeaderOverride,
} from '../../shared/providers/model-runtime.js'
import { usageRequestOf } from './chat-usage.js'
import { logWarn } from './log.js'
import { providerFetch } from './provider-fetch.js'

const maxTitleChars = 24
// A non-thinking model needs little room; a thinking one may spend tokens before the title
const titleTokens = 128
const thinkingTitleTokens = 512
const head = 300
const tail = 150
const endHead = 80
const replyHead = 400
// A title is not worth a provider's full request timeout; the fallback covers a slow endpoint
const requestTimeoutMs = 20_000

export const instruction = `You name a chat conversation from its first user request. A draft title is an offline cut of the request: it may contain typos and is only a hint, so write the title from the request itself when the draft does not match what the user meant.

Reply with the title only. One line, no quotes, no Markdown, no punctuation at the end.

- As short as it can be while still naming the task: at most 12 characters for Chinese, Japanese or Korean, at most 4 words otherwise.
- Name the task, not the wording.
- Write in the language the user wrote in.
- The request may contain typos, misspelled words, or wrong homophones picked by an input method. Name the task the user meant, and write the corrected words in the title.
- Correct a word only when the context makes the intended word clear.
- Keep proper nouns, library names, code identifiers and file paths exactly as written.
- Do not mention or explain a correction.
- When the request is too short to name a task, use the start of the assistant reply.`

export const retryInstruction = `Reply with only a short title for this chat, in the user's language: one line, no quotes, at most 4 words or 12 Chinese, Japanese or Korean characters. Fix typos when the intended word is clear, keep names as written. No explanation.`

const edgeMarks = /^[\s"'`“”‘’「」『』《》]+|[\s"'`“”‘’「」『』《》]+$/g
const edgePunctuation = /[\s。.!！?？,，;；:：、…]+$/g
const word = /[\p{L}\p{N}]/u

const clipped = (text: string, first: number, last: number) => {
  const chars = Array.from(text)

  if (chars.length <= first + last) {
    return text
  }

  const headPart = first > 0 ? chars.slice(0, first).join('') : ''
  const tailPart = last > 0 ? chars.slice(-last).join('') : ''

  return [headPart, tailPart].filter(Boolean).join('\n[…]\n')
}

const line = (label: string, text: string) => `${label}: ${text.replace(/\s+/g, ' ').trim()}`

/** The cleaned draft plus the end of a long request, where the actual ask often sits. */
const inputFor = (prompt: string, reply?: string) => {
  const draft = titleFromPrompt(prompt)
  const parts: string[] = []

  if (draft) {
    parts.push(line('Draft title', draft))

    if (Array.from(prompt).length > Array.from(draft).length + 40) {
      parts.push(line('Request ends', clipped(prompt, 0, endHead)))
    }
  } else if (prompt.trim()) {
    parts.push(line('Request', clipped(prompt, head, tail)))
  }

  if (reply) {
    parts.push(line('Assistant reply starts', clipped(reply, replyHead, 0)))
  }

  return parts.join('\n\n')
}

/** The retry carries the draft and a short tail, so nothing can make the model refuse the length. */
const retryInputFor = (prompt: string, reply?: string) => {
  const draft = titleFromPrompt(prompt)
  const parts = [draft ? line('Draft title', draft) : '']

  if (draft && Array.from(prompt).length > Array.from(draft).length + 40) {
    parts.push(line('Request ends', clipped(prompt, 0, endHead)))
  }

  if (reply) {
    parts.push(line('Assistant reply starts', clipped(reply, replyHead, 0)))
  }

  return parts.filter(Boolean).join('\n\n')
}

const capped = (text: string) => clipTitle(text, maxTitleChars)

const tidy = (line: string) =>
  line
    .replace(/^(?:title|标题)\s*[:：]\s*/i, '')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^[*_]{1,3}/, '')
    .replace(/[*_]{1,3}$/, '')
    .replace(/\s+/g, ' ')
    .replace(edgeMarks, '')
    .trim()

/** One plain line, under the cap, with no wrapper the model may have added despite the request. */
export const cleanTitle = (text: string) => {
  const line = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry && !/^(?:`{3,}|~{3,})/.test(entry))

  if (!line) {
    return ''
  }

  const title = capped(tidy(line)).replace(edgePunctuation, '').trim()

  return word.test(title) ? title : ''
}

/**
 * A greeting or a two-word request gives a title nothing to work with. Those wait for the first
 * reply, which carries the actual task; everything else is titled as soon as the message is sent.
 */
export const isThinTitlePrompt = (text: string) => {
  const trimmed = text.trim()

  if (!trimmed) {
    return true
  }

  // Pasted code and links alone name nothing; the first reply says what the chat is about
  if (!titleFromPrompt(trimmed)) {
    return true
  }

  const letters = Array.from(trimmed).filter((char) => word.test(char)).length
  const spaced = /\s/.test(trimmed)
  const words = spaced ? trimmed.split(/\s+/).filter((part) => word.test(part)).length : 1

  return letters < 5 || (spaced && words <= 2 && letters < 24)
}

/**
 * A side request: a tool would let the model call it mid-turn and the call would join the
 * transcript. A failure only costs the title.
 */
export const suggestChatTitle = async (input: {
  prompt: string
  /** The first reply, when the prompt alone was too short to name the task. */
  reply?: string
  models: Models
  model: Model<Api>
  provider: ModelProvider
  signal?: AbortSignal
}): Promise<{ title: string; requests: ChatUsageRequest[] }> => {
  const body = inputFor(input.prompt, input.reply)
  const retryBody = retryInputFor(input.prompt, input.reply) || body
  const limit = input.model.maxTokens
  const tokens = Math.min(input.model.reasoning ? thinkingTitleTokens : titleTokens, limit)

  const { model: requestModel, reasoning } = lowestThinkingRequest(input.model)
  const requests: ChatUsageRequest[] = []

  const ask = async (systemPrompt: string, content: string, maxTokens: number) => {
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), requestTimeoutMs)
    const signal = input.signal ? AbortSignal.any([input.signal, timeout.signal]) : timeout.signal

    try {
      return await input.models.completeSimple(
        requestModel,
        {
          systemPrompt,
          messages: [{ role: 'user', content, timestamp: Date.now() }],
        },
        {
          // An id of its own: some upstreams reject a request without one, and it must not share the
          // conversation's session/thread state with the run it is running beside
          sessionId: randomUUID(),
          signal,
          maxTokens,
          ...(reasoning ? { reasoning } : {}),
          fetch: providerFetch,
          ...modelRetryOptions,
          ...providerHeaderOverride(input.provider.headers),
        },
      )
    } finally {
      clearTimeout(timer)
    }
  }

  const prompts = [instruction, retryInstruction]

  for (let attempt = 0; attempt < prompts.length && !input.signal?.aborted; attempt += 1) {
    try {
      const attemptTokens =
        attempt === 0 ? tokens : Math.min(thinkingTitleTokens, tokens * 2, limit)
      const final = await ask(
        prompts[attempt] ?? instruction,
        attempt === 0 ? body : retryBody,
        attemptTokens,
      )
      const usageRequest = usageRequestOf(input.model, final.usage)

      if (usageRequest) {
        requests.push(usageRequest)
      }

      const title = cleanTitle(contentText(final.content))

      if (title) {
        return { title, requests }
      }

      logWarn('chat', 'title generation returned no title', {
        attempt: attempt + 1,
        provider: input.provider.id,
        model: input.model.id,
        stopReason: final.stopReason,
        ...(final.errorMessage ? { error: final.errorMessage } : {}),
      })
    } catch (error) {
      if (input.signal?.aborted) {
        break
      }

      logWarn('chat', 'title generation failed', {
        attempt: attempt + 1,
        detail: messageOf(error),
      })
    }
  }

  // A refused reply or a truncated one still leaves the conversation with a usable short title
  const source =
    isThinTitlePrompt(input.prompt) && input.reply ? input.reply : input.prompt || input.reply

  return { title: cleanTitle(titleFromPrompt(source ?? '')), requests }
}
