import type { ChatUsageOverviewSession } from '../../../shared/chat/chat.js'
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

const rangeDays = { '7d': 7, '30d': 30, '90d': 90, '180d': 180 } as const

export const dayWindow = (days: number) => {
  const end = new Date()
  end.setHours(0, 0, 0, 0)
  const start = new Date(end)
  start.setDate(start.getDate() - (days - 1))

  return { start: dayKeyOf(start), end: dayKeyOf(end) }
}

export const useUsageFilter = (sessions: Ref<ChatUsageOverviewSession[]>) => {
  const range = shallowRef<keyof typeof rangeDays>('180d')
  const selectedDay = shallowRef('')
  const graphKey = shallowRef(0)

  const bounds = computed(() => dayWindow(rangeDays[range.value]))

  const visible = computed(() => {
    const { start, end } = bounds.value

    return sessions.value.filter((entry) => {
      const day = dayOf(entry.createdAt)

      return day >= start && day <= end
    })
  })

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
      !visible.value.some((entry) => dayOf(entry.createdAt) === selectedDay.value)
    ) {
      clearDay()
    }
  })

  return { range, visible, selectedDay, toggleDay, clearDay, graphKey }
}
