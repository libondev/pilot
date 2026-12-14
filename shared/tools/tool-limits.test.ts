import { describe, expect, it } from 'vite-plus/test'
import { readToolLimitsEnabled } from './tool-limits.js'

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
