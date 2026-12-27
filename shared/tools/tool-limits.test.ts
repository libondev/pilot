import { describe, expect, it } from 'vite-plus/test'
import {
  readToolConcurrency,
  readToolLimitsEnabled,
  subagentLimitsOf,
  toolConcurrencyBounds,
  toolConcurrencyDefault,
} from './tool-limits.js'

describe('readToolLimitsEnabled', () => {
  it('keeps the budget on when the file has nothing to say', () => {
    expect(readToolLimitsEnabled(undefined)).toBe(true)
    expect(readToolLimitsEnabled('false')).toBe(true)
    expect(readToolLimitsEnabled(null)).toBe(true)
  })

  it('turns it off only for an explicit false', () => {
    expect(readToolLimitsEnabled(false)).toBe(false)
    expect(readToolLimitsEnabled(true)).toBe(true)
  })
})

describe('subagentLimitsOf', () => {
  it('uses the saved ceilings when the budget is on', () => {
    expect(
      subagentLimitsOf({ limitsEnabled: true, maxRounds: 30, maxCalls: 90, maxExtensions: 2 }),
    ).toEqual({ maxSteps: 30, maxToolCalls: 90 })
  })

  it('leaves sub-agents unbounded when the budget is off', () => {
    expect(
      subagentLimitsOf({ limitsEnabled: false, maxRounds: 30, maxCalls: 90, maxExtensions: 2 }),
    ).toEqual({ maxSteps: Infinity, maxToolCalls: Infinity })
  })
})

describe('readToolConcurrency', () => {
  it('defaults to ten and clamps a stored value to the bounds', () => {
    expect(readToolConcurrency(undefined)).toBe(toolConcurrencyDefault)
    expect(readToolConcurrency('8')).toBe(toolConcurrencyDefault)
    expect(readToolConcurrency(0)).toBe(toolConcurrencyBounds.min)
    expect(readToolConcurrency(99)).toBe(toolConcurrencyBounds.max)
    expect(readToolConcurrency(6.6)).toBe(7)
  })
})
