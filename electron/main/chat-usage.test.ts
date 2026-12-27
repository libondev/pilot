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
    usedAt: '2026-12-01T10:00:00.000Z',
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
  const totalCostOf = (overview: Awaited<ReturnType<typeof usageOverview>>) =>
    overview.entries.reduce((sum, entry) => sum + entry.cost, 0)
  const historical = await usageOverview([row], [])
  expect(totalCostOf(historical)).toBeGreaterThan(0)
  const both = await usageOverview([{ ...row, model }], [])
  expect(totalCostOf(both)).toBeCloseTo(2 * totalCostOf(historical))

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
  expect(totalCostOf(custom)).toBeCloseTo(0.014, 6)
})

it('splits a reply between its own model and the model a tool call used', async () => {
  const chat = { providerId: 'p', modelId: 'chat-model' }
  const image = { providerId: 'p', modelId: 'image-model' }
  const overview = await usageOverview(
    [
      {
        id: 's1',
        containerId: 'default',
        archived: false,
        title: 'Chat',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-02T00:00:00.000Z',
        usedAt: '2026-12-01T10:00:00.000Z',
        model: chat,
        values: {
          input: 300,
          output: 60,
          cacheRead: 0,
          cacheWrite: 0,
          requests: [
            {
              model: image,
              input: 100,
              output: 20,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 120,
            },
          ],
        },
      },
    ],
    [
      {
        id: 'p',
        name: 'Provider',
        protocol: 'openai-completions',
        auth: 'none',
        baseUrl: 'https://example.com',
        models: [
          {
            id: 'chat-model',
            name: 'Chat Model',
            cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
          },
          { id: 'image-model', cost: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 } },
        ],
      },
    ],
  )

  expect(overview.sessions).toEqual([
    {
      id: 's1',
      containerId: 'default',
      title: 'Chat',
      archived: false,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-02T00:00:00.000Z',
    },
  ])

  const byModel = Object.fromEntries(overview.entries.map((entry) => [entry.model.modelId, entry]))
  expect(byModel['chat-model']).toMatchObject({
    providerName: 'Provider',
    modelName: 'Chat Model',
    input: 200,
    output: 40,
    usedAt: '2026-12-01T10:00:00.000Z',
  })
  expect(byModel['chat-model']?.cost).toBeCloseTo((200 * 1 + 40 * 2) / 1_000_000)
  expect(byModel['image-model']).toMatchObject({
    providerName: 'Provider',
    modelName: 'image-model',
    input: 100,
    output: 20,
  })
  expect(byModel['image-model']?.cost).toBeCloseTo((100 * 10 + 20 * 20) / 1_000_000)
})

it('carries the parent link for a child session in the overview', async () => {
  const overview = await usageOverview(
    [
      {
        id: 'child',
        parentSessionId: 'root',
        containerId: 'default',
        archived: false,
        title: 'Child',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
        usedAt: '2026-12-01T10:00:00.000Z',
        model: { providerId: 'test', modelId: 'm' },
        values: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    [],
  )

  expect(overview.sessions).toEqual([
    expect.objectContaining({ id: 'child', parentSessionId: 'root' }),
  ])
})
