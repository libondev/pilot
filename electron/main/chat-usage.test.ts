import type { AssistantMessage } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { replyUsageOf, usageOverview } from './chat-usage.js'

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

it("adds a continuation's earlier totals to the new turn's totals", () => {
  const usage = replyUsageOf({
    earlier: {
      input: 100,
      output: 20,
      cacheRead: 3,
      cacheWrite: 4,
      totalTokens: 127,
      totals: { input: 100, output: 20, cacheRead: 3, cacheWrite: 4 },
    },
    totals: { input: 10, output: 2, cacheRead: 0, cacheWrite: 1 },
    requests: 1,
  })
  expect(usage?.totals).toEqual({ input: 110, output: 22, cacheRead: 3, cacheWrite: 5 })
})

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

it('uses local catalog prices for past replies and tool calls while respecting saved prices', async () => {
  const model = { providerId: 'anthropic', modelId: 'claude-sonnet-4-6' }
  const tool = { providerId: 'old', modelId: 'missing' }
  const row = {
    id: 'session',
    containerId: 'default',
    archived: true,
    title: 'Chat',
    createdAt: '',
    updatedAt: '',
    model: tool,
    values: {
      input: 20000,
      output: 4000,
      cacheRead: 0,
      cacheWrite: 0,
      requests: [
        { model, input: 10000, output: 2000, cacheRead: 0, cacheWrite: 0, totalTokens: 12000 },
      ],
    },
  }
  const historical = await usageOverview([row], [])
  expect(historical.totalCost).toBeGreaterThan(0)
  const both = await usageOverview([{ ...row, model }], [])
  expect(both.totalCost).toBeCloseTo(2 * historical.totalCost)

  const custom = await usageOverview(
    [row],
    [
      {
        id: 'anthropic',
        name: 'Custom',
        protocol: 'anthropic-messages',
        auth: 'none',
        baseUrl: 'https://example.com',
        models: [{ id: model.modelId, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
      },
    ],
  )
  expect(custom.totalCost).toBeCloseTo(0.014, 6)
})
