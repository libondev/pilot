import type { ChatUsage, ChatUsageRow, ModelChoice } from '../../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { useChatContext } from './use-chat-context.js'

const modelRef = { providerId: 'test', modelId: 'm1' }

const models: ModelChoice[] = [
  {
    providerId: 'test',
    providerName: 'Test',
    modelId: 'm1',
    modelName: 'M1',
    thinkingLevels: [],
    thinkingLevelLabels: {},
    available: true,
    contextWindow: 1_000_000,
    maxTokens: 16_384,
    cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 },
  },
]

const measuredUsage: ChatUsage = {
  input: 1000,
  cacheRead: 299_000,
  cacheWrite: 0,
  output: 2000,
  totalTokens: 302_000,
  context: {
    systemPrompt: 5000,
    skills: 1000,
    tools: 4000,
    messages: 290_000,
  },
  totals: {
    input: 1000,
    cacheRead: 299_000,
    cacheWrite: 0,
    output: 2000,
  },
}

const abortedZeroUsage: ChatUsage = {
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  totalTokens: 0,
  totals: {
    input: 300,
    cacheRead: 99_700,
    cacheWrite: 0,
    output: 500,
  },
}

describe('useChatContext', () => {
  it('skips a trailing zero-prompt aborted reply and keeps the last measured context', () => {
    const ctx = useChatContext(
      () => ({
        model: modelRef,
        compaction: {
          compactedSeq: 1,
          compactedAt: '2026-01-01T00:00:00.000Z',
          estimatedTokens: 249_000,
        },
        messages: [
          {
            seq: 2,
            createdAt: '2026-01-01T00:01:00.000Z',
            model: modelRef,
            usage: measuredUsage,
          },
          {
            seq: 4,
            createdAt: '2026-01-01T00:02:00.000Z',
            model: modelRef,
            usage: abortedZeroUsage,
          },
        ],
      }),
      () => models,
    )

    expect(ctx.used.value).toBe(302_000)
    expect(ctx.estimated.value).toBe(false)
    expect(ctx.breakdown.value).toEqual(measuredUsage.context)
    expect(ctx.output.value).toBe(2000)
    // Both replies still count toward the conversation's billed cost
    expect(ctx.cost.value).toBeGreaterThan(0)
  })

  it('adds session-level side usage to the conversation cost', () => {
    const ctx = useChatContext(
      () => ({
        model: modelRef,
        messages: [],
        sideUsage: {
          input: 1_000_000,
          cacheRead: 0,
          cacheWrite: 0,
          output: 0,
          requests: [
            {
              input: 1_000_000,
              cacheRead: 0,
              cacheWrite: 0,
              output: 0,
              totalTokens: 1_000_000,
              model: modelRef,
            },
          ],
        },
      }),
      () => models,
    )

    expect(ctx.cost.value).toBeCloseTo(1)
    expect(ctx.conversationCost.value).toBe(0)
    expect(ctx.toolCost.value).toBeCloseTo(1)
  })

  it('separates the conversation cost from the tool calls on a reply', () => {
    const subagent = { providerId: 'test', modelId: 'sub' }
    const replyUsage: ChatUsage = {
      ...measuredUsage,
      totals: {
        input: 1_001_000,
        cacheRead: 0,
        cacheWrite: 0,
        output: 2000,
        requests: [
          {
            input: 1_000_000,
            cacheRead: 0,
            cacheWrite: 0,
            output: 0,
            totalTokens: 1_000_000,
            model: subagent,
          },
        ],
      },
    }
    const ctx = useChatContext(
      () => ({
        model: modelRef,
        messages: [
          { seq: 1, createdAt: '2026-01-01T00:00:00.000Z', model: modelRef, usage: replyUsage },
        ],
      }),
      () => [
        ...models,
        {
          ...models[0]!,
          modelId: 'sub',
          modelName: 'Sub',
          cost: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0 },
        },
      ],
    )

    // Own 1000 input + 2000 output at the chat model, the subagent's 1M input at its own rates
    expect(ctx.conversationCost.value).toBeCloseTo((1000 * 1 + 2000 * 2) / 1_000_000)
    expect(ctx.toolCost.value).toBeCloseTo(5)
    expect(ctx.cost.value).toBeCloseTo(ctx.conversationCost.value + ctx.toolCost.value)
  })

  it('shows extra precision instead of rounding a near-full cache rate to 100.0', () => {
    const nearFull: ChatUsage = {
      input: 100,
      cacheRead: 999_900,
      cacheWrite: 0,
      output: 0,
      totalTokens: 1_000_000,
      totals: { input: 100, cacheRead: 999_900, cacheWrite: 0, output: 0 },
    }
    const exact: ChatUsage = {
      input: 0,
      cacheRead: 1_000_000,
      cacheWrite: 0,
      output: 0,
      totalTokens: 1_000_000,
      totals: { input: 0, cacheRead: 1_000_000, cacheWrite: 0, output: 0 },
    }
    const ctxOf = (usage: ChatUsage) =>
      useChatContext(
        () => ({
          model: modelRef,
          messages: [{ seq: 1, createdAt: '2026-01-01T00:00:00.000Z', model: modelRef, usage }],
        }),
        () => models,
      )

    expect(ctxOf(nearFull).cachePercentText.value).toBe('99.9')
    expect(ctxOf(exact).cachePercentText.value).toBe('100.0')
  })

  it('reports the share of the window where a run compacts on its own', () => {
    const ctxOf = (maxTokens: number) =>
      useChatContext(
        () => ({ model: modelRef, messages: [] }),
        () => [{ ...models[0]!, maxTokens }],
      )

    // A small ceiling leaves the shared 85% line; a ceiling past 12% of the window is capped
    expect(ctxOf(16_384).compactAtPercent.value).toBeCloseTo(90)
    expect(ctxOf(384_000).compactAtPercent.value).toBeCloseTo(85)
  })

  it('still falls back to the compaction estimate when no reply after the cut measured a prompt', () => {
    const ctx = useChatContext(
      () => ({
        model: modelRef,
        compaction: {
          compactedSeq: 2,
          compactedAt: '2026-01-01T00:02:00.000Z',
          estimatedTokens: 249_000,
        },
        messages: [
          {
            seq: 2,
            createdAt: '2026-01-01T00:01:00.000Z',
            model: modelRef,
            usage: measuredUsage,
          },
          {
            seq: 4,
            createdAt: '2026-01-01T00:03:00.000Z',
            model: modelRef,
            usage: abortedZeroUsage,
          },
        ],
      }),
      () => models,
    )

    expect(ctx.used.value).toBe(249_000)
    expect(ctx.estimated.value).toBe(true)
    expect(ctx.cachePercentText.value).toBeUndefined()
  })

  it('applies global auto and background compaction switches', () => {
    const customModels: ModelChoice[] = [
      {
        ...models[0]!,
        contextWindow: 100_000,
        maxTokens: 8_192,
      },
    ]

    const defaults = useChatContext(
      () => ({ model: modelRef, messages: [] }),
      () => customModels,
    )
    expect(defaults.budget.value?.autoEnabled).toBe(true)
    expect(defaults.budget.value?.backgroundTrigger).toBeGreaterThan(0)
    expect(defaults.budget.value?.backgroundTrigger).toBeLessThan(defaults.budget.value!.trigger)
    expect(defaults.compactAtPercent.value).toBeGreaterThan(0)

    const noBackground = useChatContext(
      () => ({ model: modelRef, messages: [] }),
      () => customModels,
      () => ({ background: false }),
    )
    expect(noBackground.budget.value?.autoEnabled).toBe(true)
    expect(noBackground.budget.value?.backgroundTrigger).toBe(0)
    expect(noBackground.compactAtPercent.value).toBeGreaterThan(0)

    const disabledAll = useChatContext(
      () => ({ model: modelRef, messages: [] }),
      () => customModels,
      () => ({ enabled: false }),
    )
    expect(disabledAll.budget.value?.autoEnabled).toBe(false)
    expect(disabledAll.budget.value?.backgroundTrigger).toBe(0)
    expect(disabledAll.compactAtPercent.value).toBe(0)
  })
})

it('adds descendant usage rows to the conversation cost', () => {
  const subagent: ChatUsageRow = {
    id: 'child',
    parentSessionId: 'parent',
    containerId: 'default',
    archived: false,
    title: 'Child',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
    usedAt: '2026-01-01T00:00:30.000Z',
    model: modelRef,
    values: { input: 1_000_000, output: 500_000, cacheRead: 0, cacheWrite: 0 },
  }
  const ctx = useChatContext(
    () => ({ model: modelRef, messages: [] }),
    () => models,
    undefined,
    () => [subagent],
  )

  // 1M input at $1/M plus 500k output at $2/M
  expect(ctx.conversationCost.value).toBe(0)
  expect(ctx.toolCost.value).toBe(0)
  expect(ctx.subagentCost.value).toBeCloseTo(2)
  expect(ctx.cost.value).toBeCloseTo(2)
})
