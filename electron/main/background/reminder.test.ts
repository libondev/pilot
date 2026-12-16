import type { Message } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { appendBackgroundReminder, withBackgroundReminder } from './reminder.js'

const user = (content: Extract<Message, { role: 'user' }>['content']): Message => ({
  role: 'user',
  content,
  timestamp: 1,
})

describe('background reminder', () => {
  it('appends the reminder to a string prompt as a second text block without mutating the original', () => {
    const original = user('fix the styles')
    const next = appendBackgroundReminder([original], 'bg-1: pnpm dev — http://localhost:5173')

    expect(original.content).toBe('fix the styles')
    expect(next).toHaveLength(1)
    expect(next[0]?.role).toBe('user')
    expect(
      next[0]?.role === 'user' && Array.isArray(next[0].content) ? next[0].content : [],
    ).toEqual([
      { type: 'text', text: 'fix the styles' },
      {
        type: 'text',
        text: '<system-reminder>bg-1: pnpm dev — http://localhost:5173</system-reminder>',
      },
    ])
  })

  it('appends to an existing content array and keeps earlier blocks', () => {
    const image = { type: 'image' as const, data: 'abc', mimeType: 'image/png' }
    const next = appendBackgroundReminder([user([image])], 'bg-1: pnpm dev')

    expect(
      next[0]?.role === 'user' && Array.isArray(next[0].content) ? next[0].content : [],
    ).toEqual([image, { type: 'text', text: '<system-reminder>bg-1: pnpm dev</system-reminder>' }])
  })

  it('leaves a request without a trailing user prompt or with empty text untouched', () => {
    const messages: Message[] = [
      {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'read',
        content: [{ type: 'text', text: 'done' }],
        isError: false,
        timestamp: 2,
      },
    ]

    expect(appendBackgroundReminder(messages, 'bg-1: pnpm dev')).toBe(messages)
    expect(appendBackgroundReminder([user('hi')], '')).toHaveLength(1)
  })

  it('adds nothing for a session with no running process', () => {
    const messages = [user('hello')]

    expect(withBackgroundReminder(messages, 'session-with-nothing')).toEqual(messages)
  })
})
