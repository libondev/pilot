import type {
  ChatContextCompaction,
  ChatMessage,
  ChatPart,
  ChatPromptInfo,
} from '../../../shared/chat/chat.js'
import type { Tool } from '@earendil-works/pi-ai'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { describe, expect, it } from 'vite-plus/test'
import { contextTokensOf, sessionComposition } from './context-composition.js'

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

const declaration: Tool = {
  name: 'search',
  description: 'find things',
  parameters: { type: 'object', properties: {} },
}

const declarations = (tools: readonly Tool[]) => estimateTextTokens(JSON.stringify(tools))

describe('sessionComposition', () => {
  it('splits a message into its kinds in seq order', () => {
    const composition = sessionComposition({
      messages: [
        message('m2', 2, 'assistant', [
          text('r1', 35),
          { id: 't1', type: 'thinking', text: 'b'.repeat(70) },
          tool('c1', '{}', 'd'.repeat(140)),
          tool('c2', '{"path":"x"}', '', true),
        ]),
        message('m1', 1, 'user', [text('p1', 35)]),
      ],
    })

    expect(composition.columns.map((column) => column.id)).toEqual(['m1', 'm2'])
    expect(composition.columns[0]!.values).toEqual({
      prompts: 10,
      replies: 0,
      thinking: 0,
      toolCalls: 0,
      system: 0,
    })
    expect(composition.columns[1]!.values).toEqual({
      prompts: 0,
      replies: 10,
      thinking: 20,
      toolCalls: 2 + 1 + 40 + 2 + 4,
      system: 0,
    })
    expect(composition.failedTools).toBe(1)
  })

  it('draws the fixed system prompt as the leading column', () => {
    const composition = sessionComposition({
      messages: [message('m1', 1, 'user', [text('p1', 35)])],
      systemPromptTokens: 12,
    })

    expect(composition.columns.map((column) => column.id)).toEqual(['system-prompt', 'm1'])
    expect(composition.columns[0]).toMatchObject({ system: 'prompt', total: 12 })
    expect(composition.columns[1]!.index).toBe(1)
    expect(composition.columns[1]!.total).toBe(10)
    expect(composition.totals).toEqual({
      prompts: 10,
      replies: 0,
      thinking: 0,
      toolCalls: 0,
      system: 12,
    })
  })

  it('counts the declarations a reply loaded as a system message of its own', () => {
    const composition = sessionComposition({
      messages: [
        message('m1', 1, 'assistant', [
          text('r1', 35),
          { id: 'd1', type: 'tools', declarations: [declaration] },
        ]),
      ],
    })
    const tokens = declarations([declaration])

    expect(composition.columns[0]!.values).toEqual({
      prompts: 0,
      replies: 10,
      thinking: 0,
      toolCalls: 0,
      system: tokens,
    })
    expect(composition.totals.system).toBe(tokens)
  })

  it('puts the compaction summary and its declarations where the cut replaced the history', () => {
    const compaction: ChatContextCompaction = {
      segments: [
        {
          summary: 's'.repeat(70),
          coveredSeq: 1,
          createdAt: '2026-01-01T00:06:00.000Z',
          tools: [declaration],
        },
      ],
      compactedSeq: 1,
      compactedAt: '2026-01-01T00:06:00.000Z',
      estimatedTokens: 100,
    }
    const composition = sessionComposition({
      messages: [
        message('m1', 1, 'user', [text('p1', 35)]),
        message('m2', 2, 'assistant', [text('r1', 35)]),
      ],
      systemPromptTokens: 12,
      compaction,
    })

    expect(composition.columns.map((column) => column.id)).toEqual([
      'system-prompt',
      'm1',
      'system-compaction',
      'm2',
    ])
    expect(composition.columns[2]).toMatchObject({
      system: 'compaction',
      total:
        estimateTextTokens(
          `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${'s'.repeat(70)}\n</summary>`,
        ) + declarations([declaration]),
    })
  })

  it('places the prompt update after the last message its seq reached', () => {
    const update = 'u'.repeat(35)
    const composition = sessionComposition({
      messages: [
        message('m1', 1, 'user', [text('p1', 35)]),
        message('m2', 2, 'assistant', [text('r1', 35)]),
        message('m3', 3, 'user', [text('p2', 35)]),
      ],
      promptUpdate: update,
      promptUpdateSeq: 2,
    })

    expect(composition.columns.map((column) => column.id)).toEqual([
      'm1',
      'm2',
      'system-update',
      'm3',
    ])
    expect(composition.columns[2]).toMatchObject({ system: 'update', total: 10 })
  })

  it('appends the prompt update as the last column without a seq', () => {
    const update = 'u'.repeat(35)
    const composition = sessionComposition({
      messages: [message('m1', 1, 'user', [text('p1', 35)])],
      promptUpdate: update,
    })

    expect(composition.columns.map((column) => column.id)).toEqual(['m1', 'system-update'])
    expect(composition.columns[1]).toMatchObject({ system: 'update', total: 10 })
  })

  it('keeps an empty message as a zero-height column', () => {
    const composition = sessionComposition({
      messages: [message('m1', 1, 'assistant', [])],
    })

    expect(composition.columns).toHaveLength(1)
    expect(composition.columns[0]!.total).toBe(0)
  })
})

describe('contextTokensOf', () => {
  it('prefers the measured context split', () => {
    const prompt: ChatPromptInfo = {
      systemPrompt: 'x'.repeat(350),
      tools: ['read'],
      skills: [],
      updates: null,
      updateSeq: null,
    }

    expect(
      contextTokensOf({ systemPrompt: 100, skills: 20, tools: 300, messages: 500 }, prompt),
    ).toBe(420)
  })

  it('falls back to the built prompt and tool names', () => {
    const prompt: ChatPromptInfo = {
      systemPrompt: 'x'.repeat(350),
      tools: ['read'],
      skills: [],
      updates: null,
      updateSeq: null,
    }

    expect(contextTokensOf(undefined, prompt)).toBe(100 + 2)
  })

  it('is zero without a measurement or a built prompt', () => {
    expect(contextTokensOf(undefined, undefined)).toBe(0)
  })
})

describe('totals', () => {
  it('add up to the whole conversation', () => {
    const composition = sessionComposition({
      messages: [
        message('m1', 1, 'user', [text('p1', 35)]),
        message('m2', 2, 'assistant', [text('r1', 35), tool('c1', '{}', 'd'.repeat(70), true)]),
      ],
      systemPromptTokens: 10,
    })
    const total = Object.values(composition.totals).reduce((sum, value) => sum + value, 0)

    expect(total).toBe(10 + 10 + 3 + 20 + 10)
    expect(composition.failedTools).toBe(1)
  })
})
