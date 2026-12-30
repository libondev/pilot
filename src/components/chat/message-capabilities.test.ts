import type { ChatMessage } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { ref } from 'vue'
import { createMessageCapabilities } from './message-capabilities.js'

const prompt = (id: string): ChatMessage => ({
  id,
  seq: 1,
  role: 'user',
  content: 'hello',
  createdAt: '2026-01-01T00:00:00.000Z',
})

const reply = (id: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  seq: 2,
  role: 'assistant',
  content: 'answer',
  createdAt: '2026-01-01T00:00:01.000Z',
  ...extra,
})

const capabilitiesOf = (items: ChatMessage[]) =>
  createMessageCapabilities({
    items: ref(items),
    streaming: ref(false),
    writable: ref(true),
    editing: ref(false),
    followUps: ref(false),
  })

describe('canContinue and canRegenerate', () => {
  it('offers continue and not regenerate for a stopped, interrupted, failed or truncated reply', () => {
    for (const extra of [
      { stopped: true },
      { interrupted: true },
      { error: 'chat.requestFailed' },
      { truncated: true },
      { stopped: true, content: '' },
      { interrupted: true, content: '' },
      { error: 'chat.requestFailed', content: '' },
      { truncated: true, content: '' },
    ] satisfies Partial<ChatMessage>[]) {
      const incomplete = reply('r1', extra)
      const capabilities = capabilitiesOf([prompt('p1'), incomplete])

      expect(capabilities.canContinue(incomplete)).toBe(true)
      expect(capabilities.canRegenerate(incomplete)).toBe(false)
    }
  })

  it('offers regenerate and not continue for a reply that finished normally', () => {
    const plain = reply('r1')
    const capabilities = capabilitiesOf([prompt('p1'), plain])

    expect(capabilities.canRegenerate(plain)).toBe(true)
    expect(capabilities.canContinue(plain)).toBe(false)
  })

  it('offers neither for a reply that is not the last or while the chat is read-only', () => {
    const interrupted = reply('r1', { interrupted: true })
    const plain = reply('r2')
    const earlier = capabilitiesOf([prompt('p1'), interrupted, prompt('p2'), plain])

    expect(earlier.canContinue(interrupted)).toBe(false)
    expect(earlier.canRegenerate(plain)).toBe(true)

    const readOnlyPlain = createMessageCapabilities({
      items: ref([prompt('p1'), plain]),
      streaming: ref(false),
      writable: ref(false),
      editing: ref(false),
      followUps: ref(false),
    })
    const readOnlyIncomplete = createMessageCapabilities({
      items: ref([prompt('p1'), interrupted]),
      streaming: ref(false),
      writable: ref(false),
      editing: ref(false),
      followUps: ref(false),
    })

    expect(readOnlyPlain.canRegenerate(plain)).toBe(false)
    expect(readOnlyIncomplete.canContinue(interrupted)).toBe(false)
  })

  it('keeps fork available while the chat is read-only', () => {
    const plain = reply('r1')
    const readOnly = createMessageCapabilities({
      items: ref([prompt('p1'), plain]),
      streaming: ref(false),
      writable: ref(false),
      editing: ref(false),
      followUps: ref(false),
    })

    expect(readOnly.canForkReply(plain)).toBe(true)
  })

  it('offers neither while a reply is still streaming', () => {
    const plain = reply('r1')
    const streaming = createMessageCapabilities({
      items: ref([prompt('p1'), plain]),
      streaming: ref(true),
      writable: ref(true),
      editing: ref(false),
      followUps: ref(false),
    })
    const interrupted = reply('r2', { interrupted: true })
    const streamingIncomplete = createMessageCapabilities({
      items: ref([prompt('p1'), interrupted]),
      streaming: ref(true),
      writable: ref(true),
      editing: ref(false),
      followUps: ref(false),
    })

    expect(streaming.canRegenerate(plain)).toBe(false)
    expect(streamingIncomplete.canContinue(interrupted)).toBe(false)
  })
})
