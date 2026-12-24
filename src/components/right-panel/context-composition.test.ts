import type { ChatMessage, ChatPart, ChatPromptInfo } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import {
  contextTokensOf,
  sessionComposition,
  type CompositionSegment,
} from './context-composition.js'

const message = (
  id: string,
  seq: number,
  role: ChatMessage['role'],
  parts: ChatPart[],
): ChatMessage => ({
  id,
  seq,
  role,
  content: '',
  parts,
  createdAt: '2026-01-01T00:00:00.000Z',
})

const text = (id: string, length: number): ChatPart => ({
  id,
  type: 'text',
  text: 'a'.repeat(length),
})

const tool = (id: string, input: string, output: string, isError?: boolean): ChatPart => ({
  id,
  type: 'tool',
  name: 'read',
  input,
  output,
  ...(isError ? { isError } : {}),
})

describe('sessionComposition', () => {
  it('splits a message into its kinds in seq order', () => {
    const composition = sessionComposition([
      message('m2', 2, 'assistant', [
        text('r1', 35),
        { id: 't1', type: 'thinking', text: 'b'.repeat(70) },
        tool('c1', '{}', 'd'.repeat(140)),
        tool('c2', '{"path":"x"}', '', true),
      ]),
      message('m1', 1, 'user', [text('p1', 35)]),
    ])

    expect(composition.columns.map((column) => column.id)).toEqual(['m1', 'm2'])
    expect(composition.columns[0]!.values).toEqual({
      prompts: 10,
      replies: 0,
      thinking: 0,
      toolCalls: 0,
    })
    expect(composition.columns[1]!.values).toEqual({
      prompts: 0,
      replies: 10,
      thinking: 20,
      toolCalls: 2 + 1 + 40 + 2 + 4,
    })
    expect(composition.failedTools).toBe(1)
  })

  it('counts context only in the totals', () => {
    const composition = sessionComposition([message('m1', 1, 'user', [text('p1', 35)])], 12)

    expect(composition.columns[0]!.total).toBe(10)
    expect(composition.totals).toEqual({
      prompts: 10,
      replies: 0,
      thinking: 0,
      toolCalls: 0,
      context: 12,
    })
  })

  it('keeps an empty message as a zero-height column', () => {
    const composition = sessionComposition([message('m1', 1, 'assistant', [])])

    expect(composition.columns).toHaveLength(1)
    expect(composition.columns[0]!.total).toBe(0)
  })
})

describe('contextTokensOf', () => {
  it('prefers the measured context split', () => {
    const prompt: ChatPromptInfo = { systemPrompt: 'x'.repeat(350), tools: ['read'], skills: [] }

    expect(
      contextTokensOf({ systemPrompt: 100, skills: 20, tools: 300, messages: 500 }, prompt),
    ).toBe(420)
  })

  it('falls back to the built prompt and tool names', () => {
    const prompt: ChatPromptInfo = { systemPrompt: 'x'.repeat(350), tools: ['read'], skills: [] }

    expect(contextTokensOf(undefined, prompt)).toBe(100 + 2)
  })

  it('is zero without a measurement or a built prompt', () => {
    expect(contextTokensOf(undefined, undefined)).toBe(0)
  })
})

const percentOf = (totals: Record<CompositionSegment, number>) => {
  const total = Object.values(totals).reduce((sum, value) => sum + value, 0)

  return Object.fromEntries(
    Object.entries(totals).map(([kind, value]) => [kind, total > 0 ? value / total : 0]),
  )
}

describe('totals', () => {
  it('add up to the whole conversation', () => {
    const composition = sessionComposition(
      [
        message('m1', 1, 'user', [text('p1', 35)]),
        message('m2', 2, 'assistant', [text('r1', 35), tool('c1', '{}', 'd'.repeat(70), true)]),
      ],
      10,
    )
    const total = Object.values(composition.totals).reduce((sum, value) => sum + value, 0)

    expect(total).toBe(10 + 10 + 3 + 20 + 10)
    expect(composition.failedTools).toBe(1)

    const percent = percentOf(composition.totals)
    expect(Object.values(percent).reduce((sum, value) => sum + value, 0)).toBeCloseTo(1)
  })
})
