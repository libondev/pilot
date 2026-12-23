import type { ChatSuggestion, ChatUsageRequest } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { contentText } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import { isRecord } from '../../shared/core/guards.js'
import {
  lowestThinkingRequest,
  modelRetryOptions,
  providerHeaderOverride,
} from '../../shared/providers/model-runtime.js'
import { usageRequestOf } from './chat-usage.js'
import { providerFetch } from './provider-fetch.js'

// Three buttons still read as a suggestion row rather than a menu
const maxSuggestions = 3
const maxLabel = 32
const maxText = 600

// The opening says what the answer is about, the tail says what is still open
const head = 1200
const tail = 4000

const instruction = `You suggest the next messages a user may want to send after an assistant reply.

Reply with a JSON array only, no prose and no code fence. Each entry is {"label": "...", "text": "..."}.

- 2 or 3 entries, the most likely next step first.
- label: a button caption, at most 6 words, no trailing punctuation.
- text: the complete message the user will send; self-contained, never "do the above".
- Write both in the language the user wrote in.
- Proposed steps must be concrete and specific to this reply.`

const clipped = (text: string) => {
  const chars = Array.from(text)

  return chars.length <= head + tail
    ? text
    : `${chars.slice(0, head).join('')}\n[…]\n${chars.slice(-tail).join('')}`
}

const suggestionOf = (value: unknown): ChatSuggestion | undefined => {
  if (!isRecord(value)) {
    return undefined
  }

  const label = typeof value.label === 'string' ? value.label.trim() : ''
  const text = typeof value.text === 'string' ? value.text.trim() : ''

  if (!label || !text) {
    return undefined
  }

  return { label: label.slice(0, maxLabel), text: text.slice(0, maxText) }
}

/** A model that wraps its array in prose still gets read; anything else yields no chips. */
const parse = (text: string): ChatSuggestion[] => {
  const start = text.indexOf('[')
  const end = text.lastIndexOf(']')

  if (start < 0 || end <= start) {
    return []
  }

  let parsed: unknown

  try {
    parsed = JSON.parse(text.slice(start, end + 1))
  } catch {
    return []
  }

  if (!Array.isArray(parsed)) {
    return []
  }

  const items: ChatSuggestion[] = []

  for (const entry of parsed) {
    const item = suggestionOf(entry)

    if (!item || items.some((existing) => existing.text === item.text)) {
      continue
    }

    items.push(item)

    if (items.length === maxSuggestions) {
      break
    }
  }

  return items
}

/**
 * A side request rather than a tool: a tool in the main loop would let the model call it mid-turn and
 * the call would become part of the transcript. A failure only costs the chips.
 */
export const suggestReplies = async (input: {
  prompt: string
  answer: string
  models: Models
  model: Model<Api>
  provider: ModelProvider
  sessionId: string
  signal?: AbortSignal
}): Promise<{ items: ChatSuggestion[]; requests: ChatUsageRequest[] }> => {
  const exchange = `User:\n${clipped(input.prompt)}\n\nAssistant:\n${clipped(input.answer)}`

  const { model: requestModel, reasoning } = lowestThinkingRequest(input.model)
  const requests: ChatUsageRequest[] = []

  try {
    const final = await input.models.completeSimple(
      requestModel,
      {
        systemPrompt: instruction,
        messages: [{ role: 'user', content: exchange, timestamp: Date.now() }],
      },
      {
        sessionId: randomUUID(),
        ...(input.signal ? { signal: input.signal } : {}),
        maxTokens: 400,
        ...(reasoning ? { reasoning } : {}),
        fetch: providerFetch,
        ...modelRetryOptions,
        ...providerHeaderOverride(input.provider.headers),
      },
    )
    const usageRequest = usageRequestOf(input.model, final.usage)

    if (usageRequest) {
      requests.push(usageRequest)
    }

    return { items: parse(contentText(final.content)), requests }
  } catch {
    return { items: [], requests }
  }
}
