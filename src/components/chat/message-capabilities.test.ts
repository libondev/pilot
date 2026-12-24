import type { ChatMessage } from '../../../shared/chat/chat.js'
import type { ChatListItem } from './message-capabilities.js'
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

const capabilitiesOf = (items: ChatListItem[]) =>
  createMessageCapabilities({
    items: ref(items),
    streaming: ref(false),
    writable: ref(true),
    editing: ref(false),
    followUps: ref(false),
  })

describe('canContinue', () => {
  it('offers continue for an interrupted reply, with or without text', () => {
    const interrupted = reply('r1', { content: '', interrupted: true })

    expect(capabilitiesOf([prompt('p1'), interrupted]).canContinue(interrupted)).toBe(true)
  })

  it('offers continue for a stopped reply with words or a tool call, and not for one that wrote nothing', () => {
    const stopped = reply('r1', {
      stopped: true,
      parts: [{ id: 't1', type: 'text', text: 'answer' }],
    })
    const toolOnly = reply('r2', {
      stopped: true,
      content: '',
      parts: [{ id: 'c1', type: 'tool', name: 'read', input: '{}' }],
    })
    const empty = reply('r3', {
      stopped: true,
      content: '',
      parts: [{ id: 's1', type: 'suggestions', items: [] }],
    })

    expect(capabilitiesOf([prompt('p1'), stopped]).canContinue(stopped)).toBe(true)
    expect(capabilitiesOf([prompt('p1'), toolOnly]).canContinue(toolOnly)).toBe(true)
    expect(capabilitiesOf([prompt('p1'), empty]).canContinue(empty)).toBe(false)
  })

  it('does not offer continue for a plain answer or a reply that is not the last', () => {
    const plain = reply('r1')
    const interrupted = reply('r1', { interrupted: true })

    expect(capabilitiesOf([prompt('p1'), plain]).canContinue(plain)).toBe(false)
    expect(capabilitiesOf([prompt('p1'), interrupted, prompt('p2')]).canContinue(interrupted)).toBe(
      false,
    )
  })
})
