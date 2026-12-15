import type { ChatUsageOverviewSession } from '../../../shared/chat/chat.js'
import type { Ref } from 'vue'
import { computed, ref, watch } from 'vue'

/** The graph matches its cells by local `YYYY-MM-DD`, so timestamps must be bucketed the same way. */
export const dayOf = (value: string) => {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return value.slice(0, 10)
  }

  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${date.getFullYear()}-${month}-${day}`
}

const rangeDays = { '7d': 7, '30d': 30, '90d': 90 } as const

export const useUsageFilter = (sessions: Ref<ChatUsageOverviewSession[]>) => {
  const range = ref<keyof typeof rangeDays | 'all'>('all')
  const selectedDay = ref('')
  const graphKey = ref(0)

  const visible = computed(() => {
    const current = range.value

    if (current === 'all') {
      return sessions.value
    }

    const limit = new Date()
    limit.setDate(limit.getDate() - rangeDays[current] + 1)
    const since = dayOf(limit.toISOString())

    return sessions.value.filter((entry) => dayOf(entry.createdAt) >= since)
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
