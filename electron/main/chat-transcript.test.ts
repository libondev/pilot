import type { TranscriptEntry } from './chat-transcript.js'
import { describe, expect, it } from 'vite-plus/test'
import { appendedTranscript, createTranscriptWriter } from './chat-transcript.js'

const userEntry = (text: string): TranscriptEntry =>
  ({ message: { role: 'user', content: text, timestamp: 1 } }) as unknown as TranscriptEntry

const assistantEntry = (text: string): TranscriptEntry =>
  ({
    message: {
      role: 'assistant',
      content: [{ type: 'text', text }],
      stopReason: 'stop',
      timestamp: 2,
    },
  }) as unknown as TranscriptEntry

const parsed = (value: string | null) => JSON.parse(value ?? 'null') as unknown

describe('createTranscriptWriter', () => {
  it('matches the whole-array encode across repeated writes and partial answers', () => {
    const writer = createTranscriptWriter(null)
    const sent: TranscriptEntry[] = []

    expect(writer.sent(sent)).toBeNull()

    sent.push(userEntry('hello'))
    expect(parsed(writer.sent(sent))).toEqual(parsed(appendedTranscript(null, sent)))

    sent.push(assistantEntry('hi'))
    expect(parsed(writer.sent(sent))).toEqual(parsed(appendedTranscript(null, sent)))

    const partial = assistantEntry('waiting')
    const withPartial = writer.partial(sent, partial)

    expect(parsed(withPartial)).toEqual(parsed(appendedTranscript(null, [...sent, partial])))
    expect(parsed(writer.sent(sent))).toEqual(parsed(appendedTranscript(null, sent)))
  })

  it('appends to a transcript the reply continues from', () => {
    const earlier = appendedTranscript(null, [userEntry('first'), assistantEntry('done')])
    const writer = createTranscriptWriter(earlier)
    const sent = [assistantEntry('more')]

    expect(parsed(writer.sent(sent))).toEqual(parsed(appendedTranscript(earlier, sent)))
  })

  it('starts over when the stored column is not a JSON array', () => {
    const writer = createTranscriptWriter('{broken')

    expect(parsed(writer.sent([userEntry('recovered')]))).toEqual(
      parsed(appendedTranscript('{broken', [userEntry('recovered')])),
    )
  })
})
