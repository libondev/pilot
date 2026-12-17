import type { ChatUsage, ModelChoice } from '../../../shared/chat/chat.js'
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
    expect(ctx.cachePercent.value).toBeUndefined()
  })
})
