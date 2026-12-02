import type { Message } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { capToolOutput, pruneToolResults, prunedToolOutputOf } from './chat-prune.js'

const big = 'x'.repeat(20_000)

const toolResult = (text: string): Message => ({
  role: 'toolResult',
  toolCallId: `call-${text.length}`,
  toolName: 'bash',
  content: [{ type: 'text', text }],
  isError: false,
  timestamp: 0,
})

const prompt = (text: string): Message => ({ role: 'user', content: text, timestamp: 0 })

const turnEnd = (): Message => ({
  role: 'assistant',
  content: [{ type: 'text', text: 'ok' }],
  api: 'openai-completions',
  provider: 'test',
  model: 'test',
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'stop',
  timestamp: 0,
})

describe('capToolOutput', () => {
  it('returns short text untouched', () => {
    expect(capToolOutput('hello world', 100)).toBe('hello world')
  })

  it('keeps both ends at a code-point boundary and reports how much was omitted', () => {
    const text = `${'😀'.repeat(60)}MIDDLE${'界'.repeat(40)}`
    const capped = capToolOutput(text, 50)

    expect(capped.startsWith('😀'.repeat(30))).toBe(true)
    expect(capped.endsWith('界'.repeat(20))).toBe(true)
    expect(capped).not.toContain('MIDDLE')
    expect(capped).toContain(`${Array.from(text).length - 50} characters omitted`)
  })
})

describe('prunedToolOutputOf', () => {
  it('keeps both ends and says how much went in between', () => {
    const text = `${'a'.repeat(4000)}MIDDLE${'z'.repeat(4000)}`
    const pruned = prunedToolOutputOf(text)

    expect(pruned.startsWith('a'.repeat(100))).toBe(true)
    expect(pruned.endsWith('z'.repeat(100))).toBe(true)
    expect(pruned).not.toContain('MIDDLE')
    expect(pruned).toContain(`${text.length - 1400} characters omitted`)
  })

  it('is a function of the text alone, so a replay writes the same bytes', () => {
    expect(prunedToolOutputOf(big)).toBe(prunedToolOutputOf(big))
  })

  it('returns an output short enough to keep whole', () => {
    expect(prunedToolOutputOf('small output')).toBe('small output')
  })

  it('stands in for an output with no text at all', () => {
    expect(prunedToolOutputOf('')).toContain('omitted to save context')
  })
})

describe('pruneToolResults', () => {
  it('keeps the newest turns in full and prunes the ones before them', () => {
    const messages = [
      prompt('first'),
      toolResult(big),
      prompt('second'),
      toolResult(big),
      prompt('third'),
      toolResult(big),
    ]
    const pruned = pruneToolResults(messages, 2)

    expect(pruned.saved).toBeGreaterThan(0)
    expect(pruned.messages[1]).not.toEqual(messages[1])
    expect(pruned.messages[3]).toEqual(messages[3])
    expect(pruned.messages[5]).toEqual(messages[5])
  })

  it('never grows a message', () => {
    const messages = [prompt('only'), toolResult('tiny')]
    const pruned = pruneToolResults(messages, 2)

    expect(pruned.saved).toBe(0)
    expect(pruned.messages).toEqual(messages)
  })

  it('keeps the newest results of a side agent, which has one task and many rounds', () => {
    const messages = [
      prompt('task'),
      turnEnd(),
      toolResult(big),
      turnEnd(),
      toolResult(big),
      turnEnd(),
      toolResult(big),
    ]
    const pruned = pruneToolResults(messages)

    expect(pruned.saved).toBeGreaterThan(0)
    expect(pruned.messages[2]).not.toEqual(messages[2])
    expect(pruned.messages[4]).toEqual(messages[4])
    expect(pruned.messages[6]).toEqual(messages[6])
  })

  it('leaves the only results of a short side run alone', () => {
    const messages = [prompt('task'), turnEnd(), toolResult(big), turnEnd(), toolResult(big)]

    expect(pruneToolResults(messages).saved).toBe(0)
  })
})
