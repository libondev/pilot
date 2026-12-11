import type { AssistantMessage } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { replyUsageOf } from './chat-usage.js'

const messageWith = (usage: Partial<AssistantMessage['usage']>): AssistantMessage => ({
  role: 'assistant',
  content: [],
  api: 'anthropic-messages',
  provider: 'test',
  model: 'claude',
  stopReason: 'stop',
  timestamp: 0,
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    ...usage,
  },
})

const fixed = { systemPrompt: 1000, skills: 200, tools: 500 }

describe('replyUsageOf', () => {
  it('keeps the last measured request when a later aborted round reported zero usage', () => {
    const measured = messageWith({
      input: 4000,
      cacheRead: 16_000,
      cacheWrite: 0,
      output: 500,
      totalTokens: 20_500,
    })

    const usage = replyUsageOf({
      measured,
      totals: {
        input: 6000,
        cacheRead: 30_000,
        cacheWrite: 0,
        output: 900,
        requests: [],
      },
      fixed,
      requests: 2,
    })

    expect(usage).toEqual({
      input: 4000,
      cacheRead: 16_000,
      cacheWrite: 0,
      output: 500,
      totalTokens: 20_500,
      context: {
        systemPrompt: 800,
        skills: 200,
        tools: 500,
        messages: 18_500,
      },
      totals: {
        input: 6000,
        cacheRead: 30_000,
        cacheWrite: 0,
        output: 900,
        context: {
          systemPrompt: 1600,
          skills: 400,
          tools: 1000,
          messages: 33_000,
        },
        requests: [],
      },
    })
  })

  it('returns undefined when aborted before any request or side call reported usage', () => {
    const usage = replyUsageOf({
      measured: undefined,
      totals: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: [] },
      fixed,
      requests: 0,
    })

    expect(usage).toBeUndefined()
  })

  it('keeps earlier usage intact when a continued turn aborts before measuring a prompt', () => {
    const earlier = {
      input: 1000,
      cacheRead: 9000,
      cacheWrite: 0,
      output: 300,
      totalTokens: 10_300,
      context: { systemPrompt: 800, skills: 200, tools: 500, messages: 8500 },
      totals: { input: 1000, cacheRead: 9000, cacheWrite: 0, output: 300 },
    }

    const usage = replyUsageOf({
      measured: undefined,
      totals: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: [] },
      fixed,
      requests: 0,
      earlier,
    })

    expect(usage).toEqual(earlier)
  })

  it('preserves side-call totals even when the reply itself never measured a prompt', () => {
    const usage = replyUsageOf({
      measured: undefined,
      totals: {
        input: 500,
        cacheRead: 0,
        cacheWrite: 0,
        output: 100,
        requests: [
          {
            input: 500,
            cacheRead: 0,
            cacheWrite: 0,
            output: 100,
            totalTokens: 600,
            model: { providerId: 'sub', modelId: 'explore' },
          },
        ],
      },
      fixed,
      requests: 0,
    })

    expect(usage?.input).toBe(0)
    expect(usage?.context).toBeUndefined()
    expect(usage?.totals?.input).toBe(500)
  })
})
