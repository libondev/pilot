import { describe, expect, it } from 'vite-plus/test'
import { contextBudgetOf } from './chat-budget.js'

describe('contextBudgetOf', () => {
  it('leaves the reply its declared ceiling and the prompt the rest', () => {
    const budget = contextBudgetOf(200_000, 8_000)

    expect(budget.inputBudget).toBe(200_000 - 8_000 - 6_000)
    expect(budget.trigger).toBe(Math.round(budget.inputBudget * 0.8))
  })

  it('keeps a prompt budget when the output ceiling reaches the whole window', () => {
    // models.dev publishes `output` equal to the window for deepseek-v3.2, grok-4.5 and others.
    // Reserving all of it left inputBudget at 0, which switches compaction off entirely.
    for (const window of [128_000, 500_000, 262_144]) {
      const budget = contextBudgetOf(window, window)

      expect(budget.inputBudget).toBeGreaterThan(0)
      expect(budget.trigger).toBeGreaterThan(0)
      expect(budget.minReduction).toBeGreaterThan(0)
    }
  })

  it('still reserves the declared ceiling when it fits inside half the window', () => {
    const budget = contextBudgetOf(200_000, 64_000)

    expect(budget.maxTokens).toBe(64_000)
    expect(budget.inputBudget).toBe(200_000 - 64_000 - 6_000)
  })

  it('reports the model ceiling even when it is capped for the reservation', () => {
    // maxTokens is what the endpoint may emit; the cap only decides how much of the window the
    // prompt is asked to leave free.
    expect(contextBudgetOf(128_000, 128_000).maxTokens).toBe(128_000)
  })

  it('never asks for more input than a tiny window can hold', () => {
    const budget = contextBudgetOf(2_000, 8_192)

    expect(budget.inputBudget).toBe(0)
    expect(budget.trigger).toBe(0)
  })
})
