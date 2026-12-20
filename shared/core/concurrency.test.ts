import { describe, expect, it } from 'vite-plus/test'
import { mapWithConcurrency } from './concurrency.js'

describe('mapWithConcurrency', () => {
  it('keeps input order while respecting the concurrency limit', async () => {
    let active = 0
    let peak = 0
    const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return item * 2
    })

    expect(results).toEqual([2, 4, 6, 8, 10, 12, 14])
    expect(peak).toBe(3)
  })

  it('handles empty input and limits larger than the item count', async () => {
    expect(await mapWithConcurrency([], 4, async (item) => item)).toEqual([])
    expect(await mapWithConcurrency(['a', 'b'], 8, async (item) => item.toUpperCase())).toEqual([
      'A',
      'B',
    ])
  })

  it('propagates a worker failure', async () => {
    await expect(
      mapWithConcurrency([1, 2, 3], 2, async (item) => {
        if (item === 2) {
          throw new Error('failed 2')
        }

        return item
      }),
    ).rejects.toThrow('failed 2')
  })
})
