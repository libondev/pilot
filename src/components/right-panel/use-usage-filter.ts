import type { ChatUsageEntry, ChatUsageOverviewSession } from '../../../shared/chat/chat.js'
import type { Ref } from 'vue'
import { computed, shallowRef, watch } from 'vue'

/** The graph matches its cells by local `YYYY-MM-DD`, so timestamps must be bucketed the same way. */
const dayKeyOf = (date: Date) => {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${date.getFullYear()}-${month}-${day}`
}

export const dayOf = (value: string) => {
  const date = new Date(value)

  return Number.isNaN(date.getTime()) ? value.slice(0, 10) : dayKeyOf(date)
}

const nextDay = (day: string) => {
  const [year, month, date] = day.split('-').map(Number)
  const next = new Date(year ?? 1970, (month ?? 1) - 1, (date ?? 1) + 1, 12)

  return dayKeyOf(next)
}

/** Local midnight of a `YYYY-MM-DD` key, in seconds for chart axes. */
export const dayTimestamp = (day: string) => {
  const [year, month, date] = day.split('-').map(Number)

  return new Date(year ?? 1970, (month ?? 1) - 1, date ?? 1).getTime() / 1000
}

const rangeDays = { '7d': 7, '30d': 30, '90d': 90, '180d': 180 } as const

export const dayWindow = (days: number) => {
  const end = new Date()
  end.setHours(0, 0, 0, 0)
  const start = new Date(end)
  start.setDate(start.getDate() - (days - 1))

  return { start: dayKeyOf(start), end: dayKeyOf(end) }
}

export type UsageTotals = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
}

const emptyTotals = (): UsageTotals => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
})

const addEntry = (totals: UsageTotals, entry: ChatUsageEntry) => {
  totals.input += entry.input
  totals.output += entry.output
  totals.cacheRead += entry.cacheRead
  totals.cacheWrite += entry.cacheWrite
  totals.cost += entry.cost
}

export const sumUsage = (entries: readonly ChatUsageEntry[]): UsageTotals => {
  const totals = emptyTotals()

  for (const entry of entries) {
    addEntry(totals, entry)
  }

  return totals
}

export const tokenTotalOf = (
  usage: Pick<UsageTotals, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>,
) => usage.input + usage.output + usage.cacheRead + usage.cacheWrite

/** Cache reads over the whole prompt; undefined when nothing was sent yet. */
export const cacheHitRateOf = (usage: Pick<UsageTotals, 'input' | 'cacheRead' | 'cacheWrite'>) => {
  const prompt = usage.input + usage.cacheRead + usage.cacheWrite

  return prompt > 0 ? usage.cacheRead / prompt : undefined
}

export type DailyUsage = {
  date: string
  cost: number
  tokens: number
}

export const dailyUsage = (entries: readonly ChatUsageEntry[]): Map<string, UsageTotals> => {
  const days = new Map<string, UsageTotals>()

  for (const entry of entries) {
    const date = dayOf(entry.usedAt)
    const totals = days.get(date) ?? emptyTotals()

    addEntry(totals, entry)
    days.set(date, totals)
  }

  return days
}

/** Every local day in the window, zero-filled, so a chart keeps its time axis without usage. */
export const dailySeries = (
  entries: readonly ChatUsageEntry[],
  bounds: { start: string; end: string },
): DailyUsage[] => {
  const days = dailyUsage(entries)
  const series: DailyUsage[] = []

  for (let date = bounds.start; date <= bounds.end; date = nextDay(date)) {
    const totals = days.get(date)

    series.push({
      date,
      cost: totals?.cost ?? 0,
      tokens: totals ? tokenTotalOf(totals) : 0,
    })
  }

  return series
}

export type UsageGroup = UsageTotals & {
  key: string
  label: string
  detail: string
  tokens: number
  sessions: number
}

export const groupUsage = (
  entries: readonly ChatUsageEntry[],
  describe: (entry: ChatUsageEntry) => { key: string; label: string; detail: string },
): UsageGroup[] => {
  const groups = new Map<string, UsageGroup & { sessionIds: Set<string> }>()

  for (const entry of entries) {
    const { key, label, detail } = describe(entry)
    const group = groups.get(key) ?? {
      ...emptyTotals(),
      key,
      label,
      detail,
      tokens: 0,
      sessions: 0,
      sessionIds: new Set<string>(),
    }

    addEntry(group, entry)
    group.tokens += tokenTotalOf(entry)
    group.sessionIds.add(entry.sessionId)
    groups.set(key, group)
  }

  return [...groups.values()]
    .map(({ sessionIds, ...group }) => ({ ...group, sessions: sessionIds.size }))
    .sort((left, right) => right.cost - left.cost)
}

export type SessionUsage = UsageTotals & {
  session: ChatUsageOverviewSession
  tokens: number
}

export const sessionUsage = (
  entries: readonly ChatUsageEntry[],
  sessions: readonly ChatUsageOverviewSession[],
): SessionUsage[] => {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const usage = new Map<string, UsageTotals>()

  for (const entry of entries) {
    const totals = usage.get(entry.sessionId) ?? emptyTotals()

    addEntry(totals, entry)
    usage.set(entry.sessionId, totals)
  }

  return [...usage].flatMap(([id, totals]) => {
    const session = byId.get(id)

    return session ? [{ ...totals, session, tokens: tokenTotalOf(totals) }] : []
  })
}

export const useUsageFilter = (entries: Ref<ChatUsageEntry[]>) => {
  const range = shallowRef<keyof typeof rangeDays>('180d')
  const selectedDay = shallowRef('')
  const graphKey = shallowRef(0)

  const bounds = computed(() => dayWindow(rangeDays[range.value]))

  const visible = computed(() => {
    const { start, end } = bounds.value

    return entries.value.filter((entry) => {
      const day = dayOf(entry.usedAt)

      return day >= start && day <= end
    })
  })

  const dayFiltered = computed(() =>
    selectedDay.value
      ? visible.value.filter((entry) => dayOf(entry.usedAt) === selectedDay.value)
      : visible.value,
  )

  const toggleDay = (date: string) => {
    selectedDay.value = selectedDay.value === date ? '' : date
  }

  const clearDay = () => {
    selectedDay.value = ''
    // PActiveGraph owns its highlight and only reads defaultSelect on mount.
    graphKey.value++
  }

  watch(range, () => {
    if (
      selectedDay.value &&
      !visible.value.some((entry) => dayOf(entry.usedAt) === selectedDay.value)
    ) {
      clearDay()
    }
  })

  return { range, bounds, visible, dayFiltered, selectedDay, toggleDay, clearDay, graphKey }
}
