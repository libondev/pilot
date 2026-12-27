import type { ChatUsageEntry, ChatUsageOverviewSession } from '../../../shared/chat/chat.js'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { nextTick, ref } from 'vue'
import {
  cacheHitRateOf,
  conversationUsage,
  dailySeries,
  dayOf,
  dayTimestamp,
  groupUsage,
  sumUsage,
  tokenTotalOf,
  useUsageFilter,
} from './use-usage-filter.js'

const entryOf = (usedAt: string, overrides: Partial<ChatUsageEntry> = {}): ChatUsageEntry => ({
  sessionId: 'session',
  usedAt,
  model: { providerId: 'provider', modelId: 'model' },
  providerName: 'Provider',
  modelName: 'Model',
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0.01,
  ...overrides,
})

const entries = ref(
  Array.from({ length: 91 }, (_, index) => {
    const usedAt = new Date(2026, 11, 15 - index, 12).toISOString()

    return entryOf(usedAt, { sessionId: String(index) })
  }),
)

afterEach(() => {
  vi.useRealTimers()
})

it('includes today in each local calendar range by reply time', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 15, 8))
  const { range, visible } = useUsageFilter(entries)
  expect(range.value).toBe('7d')
  expect(visible.value).toHaveLength(7)
  for (const days of [7, 30, 90] as const) {
    range.value = `${days}d`
    expect(visible.value).toHaveLength(days)
    expect(visible.value[0].sessionId).toBe('0')
  }
})

it('toggles a day and resets the graph when the range excludes it', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 15, 8))
  const { range, dayFiltered, selectedDay, toggleDay, graphKey } = useUsageFilter(entries)
  const recent = dayOf(entries.value[3].usedAt)
  const older = dayOf(entries.value[20].usedAt)
  toggleDay(recent)
  expect(selectedDay.value).toBe(recent)
  expect(dayFiltered.value.map((entry) => entry.sessionId)).toEqual(['3'])
  toggleDay(recent)
  expect(selectedDay.value).toBe('')
  expect(dayFiltered.value).toHaveLength(7)
  range.value = '30d'
  await nextTick()
  toggleDay(older)
  expect(dayFiltered.value.map((entry) => entry.sessionId)).toEqual(['20'])
  range.value = '7d'
  await nextTick()
  expect(selectedDay.value).toBe('')
  expect(graphKey.value).toBe(1)
})

it('sums token parts, cost and cache hit rate', () => {
  const totals = sumUsage([
    entryOf('2026-12-15T10:00:00.000Z', {
      input: 100,
      output: 50,
      cacheRead: 850,
      cacheWrite: 50,
      cost: 0.2,
    }),
    entryOf('2026-12-14T10:00:00.000Z', {
      input: 100,
      output: 50,
      cacheRead: 850,
      cacheWrite: 50,
      cost: 0.3,
    }),
  ])

  expect(totals).toEqual({
    input: 200,
    output: 100,
    cacheRead: 1700,
    cacheWrite: 100,
    cost: 0.5,
  })
  expect(tokenTotalOf(totals)).toBe(2100)
  expect(cacheHitRateOf(totals)).toBeCloseTo(1700 / 2000)
  expect(cacheHitRateOf({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined()
})

it('groups by model and workspace, busiest cost first', () => {
  const list = [
    entryOf('2026-12-15T10:00:00.000Z', {
      sessionId: 'one',
      model: { providerId: 'p', modelId: 'a' },
      providerName: 'P',
      modelName: 'A',
      cost: 0.4,
    }),
    entryOf('2026-12-14T10:00:00.000Z', {
      sessionId: 'two',
      model: { providerId: 'p', modelId: 'b' },
      providerName: 'P',
      modelName: 'B',
      cost: 0.1,
    }),
    entryOf('2026-12-13T10:00:00.000Z', {
      sessionId: 'three',
      model: { providerId: 'p', modelId: 'a' },
      providerName: 'P',
      modelName: 'A',
      cost: 0.2,
    }),
  ]

  const groups = groupUsage(list, (entry) => ({
    key: `${entry.model.providerId}/${entry.model.modelId}`,
    label: entry.modelName,
    detail: entry.providerName,
  }))

  expect(groups.map((group) => [group.label, group.detail, group.sessions])).toEqual([
    ['A', 'P', 2],
    ['B', 'P', 1],
  ])
  expect(groups[0]?.cost).toBeCloseTo(0.6)
  expect(groups[1]?.cost).toBeCloseTo(0.1)
})

it('fills the series with empty days and adds up a day from every reply', () => {
  const series = dailySeries(
    [
      entryOf(new Date(2026, 11, 14, 8).toISOString(), { cost: 0.1, input: 10, output: 5 }),
      entryOf(new Date(2026, 11, 14, 20).toISOString(), { cost: 0.2, input: 20, output: 10 }),
    ],
    { start: '2026-12-13', end: '2026-12-15' },
  )

  expect(series).toEqual([
    { date: '2026-12-13', cost: 0, tokens: 0 },
    { date: '2026-12-14', cost: expect.closeTo(0.3), tokens: 45 },
    { date: '2026-12-15', cost: 0, tokens: 0 },
  ])
  expect(dayTimestamp('2026-12-14')).toBe(new Date(2026, 11, 14).getTime() / 1000)
})

it('rolls subagent usage into the root conversation and keeps the child breakdown', () => {
  const session = (
    id: string,
    title: string,
    parentSessionId?: string,
  ): ChatUsageOverviewSession => ({
    id,
    ...(parentSessionId ? { parentSessionId } : {}),
    containerId: 'default',
    title,
    archived: false,
    createdAt: '',
    updatedAt: '',
  })
  const sessions = [
    session('root', 'Root'),
    session('child', 'Child', 'root'),
    session('grand', 'Grand', 'child'),
  ]
  const ranked = conversationUsage(
    [
      entryOf('2026-12-15T10:00:00.000Z', { sessionId: 'root', cost: 0.1 }),
      entryOf('2026-12-15T10:00:00.000Z', { sessionId: 'child', cost: 0.2 }),
      entryOf('2026-12-15T10:00:00.000Z', { sessionId: 'grand', cost: 0.3 }),
      entryOf('2026-12-15T10:00:00.000Z', { sessionId: 'gone', cost: 9 }),
    ],
    sessions,
  )

  expect(ranked).toHaveLength(1)
  expect(ranked[0]).toMatchObject({ session: { id: 'root' }, tokens: 45 })
  expect(ranked[0]?.cost).toBeCloseTo(0.6)
  expect(
    ranked[0]?.subagents.map((child) => ({
      id: child.session.id,
      depth: child.depth,
      cost: child.cost,
      tokens: child.tokens,
    })),
  ).toEqual([
    { id: 'child', depth: 1, cost: 0.2, tokens: 15 },
    { id: 'grand', depth: 2, cost: 0.3, tokens: 15 },
  ])
})

it('counts a child with no listed parent as its own conversation', () => {
  const sessions: ChatUsageOverviewSession[] = [
    {
      id: 'child',
      parentSessionId: 'root',
      containerId: 'default',
      title: 'Child',
      archived: false,
      createdAt: '',
      updatedAt: '',
    },
  ]
  const ranked = conversationUsage(
    [entryOf('2026-12-15T10:00:00.000Z', { sessionId: 'child', cost: 0.2 })],
    sessions,
  )

  expect(ranked).toHaveLength(1)
  expect(ranked[0]).toMatchObject({ session: { id: 'child' }, cost: 0.2 })
})
