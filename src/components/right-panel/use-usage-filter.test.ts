import { afterEach, expect, it, vi } from 'vite-plus/test'
import { nextTick, ref } from 'vue'
import { dayOf, useUsageFilter } from './use-usage-filter.js'

const sessions = ref(
  Array.from({ length: 91 }, (_, index) => {
    const createdAt = new Date(2026, 11, 15 - index, 12).toISOString()
    return {
      id: String(index),
      containerId: 'default',
      title: '',
      createdAt,
      updatedAt: createdAt,
      model: { providerId: 'provider', modelId: 'model' },
      archived: false,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }
  }),
)

afterEach(() => {
  vi.useRealTimers()
})

it('includes today in each local calendar range', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 15, 8))
  const { range, visible } = useUsageFilter(sessions)
  expect(visible.value).toHaveLength(91)
  for (const days of [7, 30, 90] as const) {
    range.value = `${days}d`
    expect(visible.value).toHaveLength(days)
    expect(visible.value[0].id).toBe('0')
  }
})

it('toggles a day and resets the graph when the range excludes it', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 15, 8))
  const { range, selectedDay, toggleDay, graphKey } = useUsageFilter(sessions)
  const day = dayOf(sessions.value[20].createdAt)
  toggleDay(day)
  expect(selectedDay.value).toBe(day)
  toggleDay(day)
  expect(selectedDay.value).toBe('')
  toggleDay(day)
  range.value = '30d'
  await nextTick()
  expect(selectedDay.value).toBe(day)
  range.value = '7d'
  await nextTick()
  expect(selectedDay.value).toBe('')
  expect(graphKey.value).toBe(1)
})
