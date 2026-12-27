import { describe, expect, it } from 'vite-plus/test'
import {
  contextBudgetOf,
  parseCompactionConfig,
  resolveCompactionPolicy,
  resolveContextBudget,
  validateCompactionConfig,
} from './chat-budget.js'

describe('contextBudgetOf', () => {
  it('compacts near 85% of the window when the declared output ceiling is large', () => {
    // deepseek-v4.1-flash: 1M window, 384k ceiling. Reserving the whole ceiling put the trigger at
    // 46.9%; the capped reply reserve keeps 15% free instead.
    const budget = contextBudgetOf(1_000_000, 384_000)

    expect(budget.trigger).toBe(1_000_000 - 30_000 - 120_000)
  })

  it('keeps the room a small output ceiling needs instead of the cap', () => {
    const budget = contextBudgetOf(200_000, 24_000)

    expect(budget.trigger).toBe(200_000 - 6_000 - 24_000)
  })

  it('never waits past 90% of the window for a tiny output ceiling', () => {
    const budget = contextBudgetOf(1_000_000, 16_384)

    expect(budget.trigger).toBe(900_000)
  })

  it('keeps compacting when a catalog entry declares output equal to the window', () => {
    for (const window of [128_000, 500_000, 262_144]) {
      const budget = contextBudgetOf(window, window)

      expect(budget.trigger).toBe(
        window - Math.max(1024, Math.round(window * 0.03)) - Math.round(window * 0.12),
      )
      expect(budget.minReduction).toBeGreaterThan(0)
    }
  })

  it('derives the cut target and summary shares from the trigger', () => {
    const budget = contextBudgetOf(200_000, 8_000)

    expect(budget.maxTokens).toBe(8_000)
    expect(budget.target).toBe(Math.round(budget.trigger * 0.6))
    expect(budget.minReduction).toBe(Math.round(budget.trigger * 0.1))
    expect(budget.summaryBudget).toBe(Math.max(1024, Math.round(budget.trigger * 0.05)))
    expect(budget.summaryLimit).toBe(Math.max(3072, Math.round(budget.trigger * 0.15)))
  })

  it('switches compaction off when the window cannot hold a prompt', () => {
    expect(contextBudgetOf(0, 8_192).trigger).toBe(0)
  })
})

describe('compaction switches and background trigger', () => {
  it('parses only boolean enabled and background flags', () => {
    expect(
      parseCompactionConfig({
        enabled: false,
        background: false,
        reserveTokens: 4096,
        ignored: 'x',
      }),
    ).toEqual({
      enabled: false,
      background: false,
    })
    expect(parseCompactionConfig({ enabled: 'no', background: 0 })).toBeUndefined()
    expect(parseCompactionConfig({})).toBeUndefined()
  })

  it('resolves policy defaults and couples background to auto compaction', () => {
    expect(resolveCompactionPolicy()).toEqual({ enabled: true, background: true })
    expect(resolveCompactionPolicy({ background: false })).toEqual({
      enabled: true,
      background: false,
    })
    expect(resolveCompactionPolicy({ enabled: false })).toEqual({
      enabled: false,
      background: false,
    })
    expect(resolveCompactionPolicy({ enabled: false, background: true })).toEqual({
      enabled: false,
      background: false,
    })
  })

  it('derives backgroundTrigger from default ratios and honors the switches', () => {
    const base = contextBudgetOf(1_000_000, 16_384)
    const largeDefault = resolveContextBudget({
      contextWindow: 1_000_000,
      maxTokens: 16_384,
    })
    expect(largeDefault.autoEnabled).toBe(true)
    expect(largeDefault.trigger).toBe(base.trigger)
    expect(largeDefault.target).toBe(base.target)
    expect(largeDefault.backgroundTrigger).toBe(base.trigger - 32_768)

    const disabledBg = resolveContextBudget({
      contextWindow: 128_000,
      maxTokens: 8_192,
      settings: { background: false },
    })
    expect(disabledBg.autoEnabled).toBe(true)
    expect(disabledBg.trigger).toBe(contextBudgetOf(128_000, 8_192).trigger)
    expect(disabledBg.backgroundTrigger).toBe(0)

    const disabledAll = resolveContextBudget({
      contextWindow: 128_000,
      maxTokens: 8_192,
      settings: { enabled: false },
    })
    expect(disabledAll.autoEnabled).toBe(false)
    expect(disabledAll.backgroundTrigger).toBe(0)

    const disabledWithBgTrue = resolveContextBudget({
      contextWindow: 128_000,
      maxTokens: 8_192,
      settings: { enabled: false, background: true },
    })
    expect(disabledWithBgTrue.autoEnabled).toBe(false)
    expect(disabledWithBgTrue.backgroundTrigger).toBe(0)
  })

  it('strictly validates untrusted compaction config payloads', () => {
    expect(validateCompactionConfig(null)).toBeNull()
    expect(validateCompactionConfig(undefined)).toBeNull()
    expect(validateCompactionConfig({})).toBeNull()
    expect(validateCompactionConfig({ enabled: true, background: false })).toEqual({
      enabled: true,
      background: false,
    })

    expect(() => validateCompactionConfig([])).toThrow(RangeError)
    expect(() => validateCompactionConfig('bad')).toThrow(RangeError)
    expect(() => validateCompactionConfig({ extra: 1 })).toThrow(RangeError)
    expect(() => validateCompactionConfig({ modelOverrides: {} })).toThrow(RangeError)
    expect(() => validateCompactionConfig({ reserveTokens: 4096 })).toThrow(RangeError)
    expect(() => validateCompactionConfig({ keepRecentTokens: 8000 })).toThrow(RangeError)
    expect(() => validateCompactionConfig({ backgroundTokens: 0 })).toThrow(RangeError)
    expect(() => validateCompactionConfig({ enabled: 'yes' })).toThrow(RangeError)
    expect(() => validateCompactionConfig({ background: 0 })).toThrow(RangeError)
  })
})
