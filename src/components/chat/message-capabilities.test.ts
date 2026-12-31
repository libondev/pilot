import type { ChatMessage } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import {
  canContinueReply,
  canCopyReply,
  canRegenerateReply,
  hasReplyText,
  hasVariants,
  lastReplyIdOf,
} from './message-capabilities.js'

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

describe('message capabilities', () => {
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

      expect(canContinueReply(incomplete)).toBe(true)
      expect(canRegenerateReply(incomplete)).toBe(false)
    }
  })

  it('offers regenerate and not continue for a reply that finished normally', () => {
    const plain = reply('r1')

    expect(canRegenerateReply(plain)).toBe(true)
    expect(canContinueReply(plain)).toBe(false)
  })

  it('identifies the last reply only when idle and ending with an assistant message', () => {
    const p1 = prompt('p1')
    const r1 = reply('r1', { interrupted: true })
    const p2 = prompt('p2')
    const r2 = reply('r2')

    expect(lastReplyIdOf([p1, r1, p2, r2], false)).toBe('r2')
    expect(lastReplyIdOf([p1, r1, p2, r2], true)).toBeUndefined()
    expect(lastReplyIdOf([p1, r1, p2], false)).toBeUndefined()
  })

  it('gates reply text, copy and variants', () => {
    const plain = reply('r1', { variantCount: 2 })
    const failed = reply('r2', { error: 'chat.requestFailed', content: 'partial' })
    const interrupted = reply('r3', { interrupted: true })

    expect(hasReplyText(plain)).toBe(true)
    expect(canCopyReply(plain)).toBe(true)
    expect(hasVariants(plain)).toBe(true)

    expect(hasReplyText(failed)).toBe(false)
    expect(canCopyReply(failed)).toBe(false)
    expect(hasReplyText(interrupted)).toBe(true)
    expect(canCopyReply(interrupted)).toBe(false)
    expect(hasVariants(interrupted)).toBe(false)
  })
})
