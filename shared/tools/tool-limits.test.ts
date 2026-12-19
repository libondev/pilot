import { describe, expect, it } from 'vite-plus/test'
import { readToolLimitsEnabled, subagentLimitsOf } from './tool-limits.js'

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
