import { describe, expect, it } from 'vite-plus/test'
import { isNearViewport } from './near-viewport.js'

const viewport = { width: 1000, height: 800 }

const rect = (top: number, left = 0, width = 400, height = 20) => ({
  top,
  bottom: top + height,
  left,
  right: left + width,
})

describe('isNearViewport', () => {
  it('treats content inside the margin as visible so it parses before the fallback paints', () => {
    expect(isNearViewport(rect(100), viewport)).toBe(true)
    expect(isNearViewport(rect(-390), viewport)).toBe(true)
    expect(isNearViewport(rect(1170), viewport)).toBe(true)
  })

  it('defers content beyond the margin', () => {
    expect(isNearViewport(rect(-900), viewport)).toBe(false)
    expect(isNearViewport(rect(-430), viewport)).toBe(false)
    expect(isNearViewport(rect(1201), viewport)).toBe(false)
    expect(isNearViewport(rect(100, -900), viewport)).toBe(false)
    expect(isNearViewport(rect(100, 1401), viewport)).toBe(false)
  })

  it('treats a zero rect from a hidden ancestor as visible', () => {
    expect(isNearViewport(rect(0, 0, 0, 0), viewport)).toBe(true)
  })
})
