<script setup lang="ts">
import type { ChatUsageOverview } from '../../../shared/chat/chat.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import PActiveGraph from 'pxd/components/active-graph'
import { computed, onMounted, ref } from 'vue'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi } from '../../ipc/electron-api.js'
import PanelToolbar from './PanelToolbar.vue'

defineProps<{ target: PanelTarget }>()

const { t, n } = useI18n()
const { panel } = usePanesContext()

const loading = ref(false)
const failure = ref('')
const data = ref<ChatUsageOverview | null>(null)
const range = ref<'7d' | '30d' | '90d' | 'all'>('all')

const rangeOptions = computed(() => [
  { label: t('rightPanel.usage.range.7d'), value: '7d' },
  { label: t('rightPanel.usage.range.30d'), value: '30d' },
  { label: t('rightPanel.usage.range.90d'), value: '90d' },
  { label: t('rightPanel.usage.range.all'), value: 'all' },
])

const load = async () => {
  if (!electronApi?.chat?.usageOverview) {
    return
  }

  loading.value = true
  failure.value = ''

  try {
    data.value = await electronApi.chat.usageOverview()
  } catch (error) {
    failure.value = error instanceof Error ? error.message : String(error)
  } finally {
    loading.value = false
  }
}

onMounted(load)

/** The graph matches its cells by local `YYYY-MM-DD`, so timestamps must be bucketed the same way. */
const dayOf = (value: string) => {
  const date = new Date(value)

  if (Number.isNaN(date.getTime())) {
    return value.slice(0, 10)
  }

  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${date.getFullYear()}-${month}-${day}`
}

const sessions = computed(() => data.value?.sessions ?? [])

const rangeDays = { '7d': 7, '30d': 30, '90d': 90 } as const

const sinceDate = computed(() => {
  const current = range.value

  if (current === 'all') {
    return ''
  }

  const limit = new Date()

  limit.setHours(0, 0, 0, 0)
  limit.setDate(limit.getDate() - rangeDays[current])

  return dayOf(limit.toISOString())
})

const inRange = (createdAt: string) => !sinceDate.value || dayOf(createdAt) >= sinceDate.value

const visible = computed(() => sessions.value.filter((entry) => inRange(entry.createdAt)))

const totalCost = computed(() => visible.value.reduce((sum, entry) => sum + entry.cost, 0))

const totalTokens = computed(() =>
  visible.value.reduce(
    (sum, entry) => sum + entry.input + entry.output + entry.cacheRead + entry.cacheWrite,
    0,
  ),
)

const graphData = computed(() => {
  const counts = new Map<string, number>()

  for (const entry of visible.value) {
    const day = dayOf(entry.createdAt)

    counts.set(day, (counts.get(day) ?? 0) + 1)
  }

  return [...counts].map(([date, count]) => ({ date, count }))
})

// PActiveGraph's built-in scale starts at 5, so a day with one to four chats would paint as the
// zero colour. One chat per day is the common case, so the scale starts at 1 and the top step is
// the busiest day: any day with a chat is coloured, the busiest gets the darkest shade.
const graphColors = computed(() => {
  const busiest = graphData.value.reduce((max, entry) => Math.max(max, entry.count), 1)
  const steps = 4
  const colors: Record<string, string> = { 0: 'var(--color-gray-alpha-200)' }
  const palette = [
    'var(--color-green-400)',
    'var(--color-green-500)',
    'var(--color-green-700)',
    'var(--color-green-900)',
  ]

  for (let index = 0; index < steps; index += 1) {
    const level = 1 + Math.round(((busiest - 1) * index) / (steps - 1))

    colors[String(level)] = palette[index]!
  }

  return colors
})

const selectedDay = ref('')

const dayFiltered = computed(() =>
  selectedDay.value
    ? visible.value.filter((entry) => dayOf(entry.createdAt) === selectedDay.value)
    : visible.value,
)

const leaderboard = computed(() =>
  [...dayFiltered.value].sort((a, b) => b.cost - a.cost).slice(0, 10),
)

const openSession = (id: string, title: string) => {
  panel.open({ kind: 'context', sessionId: id, title: title || t('chat.untitled') })
}
</script>

<template>
  <div class="size-full flex flex-col">
    <PanelToolbar
      :title="t('rightPanel.view.usage')"
      :busy="loading"
      :wrap="false"
      @refresh="load()"
    />

    <div v-if="loading && !data" class="flex-1 flex items-center justify-center">
      <PSpinner />
    </div>

    <PAlert v-else-if="failure" variant="error" class="m-2" :text="failure" />

    <PScrollArea
      v-else-if="data"
      class="flex-1 min-h-0"
      content-class="p-4 pbe-12"
      fader-direction="vertical"
    >
      <div class="space-y-5">
        <div class="max-w-[800px]">
          <PSegmented v-model="range" full-width size="sm" :options="rangeOptions" />
        </div>

        <dl class="max-w-[800px] grid grid-cols-2 gap-4 text-xs">
          <div>
            <dt class="text-foreground-secondary">{{ t('rightPanel.usage.totalCost') }}</dt>
            <dd class="tabular-nums text-sm text-foreground">{{ n(totalCost, 'cost') }}</dd>
          </div>
          <div>
            <dt class="text-foreground-secondary">{{ t('rightPanel.usage.totalTokens') }}</dt>
            <dd class="tabular-nums text-sm text-foreground">{{ n(totalTokens, 'tokens') }}</dd>
          </div>
          <div>
            <dt class="text-foreground-secondary">{{ t('rightPanel.usage.sessions') }}</dt>
            <dd class="tabular-nums text-sm text-foreground">{{ n(visible.length) }}</dd>
          </div>
        </dl>

        <section>
          <h2 class="mbe-2 text-xs text-foreground-secondary">
            {{ t('rightPanel.usage.activity') }}
          </h2>
          <!-- The graph sizes itself; its tooltip is absolutely positioned and clipped by any scroll
               box, so the padding keeps a tooltip on the first row or the last column inside it. -->
          <div class="overflow-x-auto scrollbar-none p-4 -m-4">
            <PActiveGraph
              v-model="selectedDay"
              :data="graphData"
              :colors="graphColors"
              :legend="true"
              :transpose="false"
            />
          </div>
        </section>

        <section v-if="leaderboard.length">
          <h2 class="mbe-2 flex items-center gap-2 text-sm text-foreground-secondary">
            <span>{{ t('rightPanel.usage.leaderboard') }}</span>
            <span v-if="selectedDay" class="tabular-nums text-foreground">
              {{ selectedDay }}
            </span>
            <button
              v-if="selectedDay"
              type="button"
              class="cursor-pointer outline-none self-focus-ring underline decoration-dotted"
              @click="selectedDay = ''"
            >
              {{ t('rightPanel.usage.clearDay') }}
            </button>
          </h2>

          <ol class="max-w-[800px] flex flex-col gap-1">
            <li
              v-for="(entry, index) in leaderboard"
              :key="entry.id"
              class="flex items-center gap-2 rounded-md px-1 py-1 text-xs cursor-pointer hover:bg-background-hover"
              @click="openSession(entry.id, entry.title)"
            >
              <span class="w-4 shrink-0 text-right tabular-nums text-foreground-secondary">
                {{ index + 1 }}
              </span>
              <button
                type="button"
                class="min-w-0 flex-1 truncate text-left outline-none self-focus-ring cursor-pointer"
                :title="entry.title"
              >
                {{ entry.title || t('chat.untitled') }}
              </button>
              <ITablerArchive
                v-if="entry.archived"
                class="size-3 shrink-0 text-foreground-secondary"
                :title="t('rightPanel.usage.archived')"
              />
              <span class="shrink-0 tabular-nums text-foreground-secondary">
                {{ n(entry.cost, 'cost') }}
              </span>
            </li>
          </ol>
        </section>
      </div>
    </PScrollArea>
  </div>
</template>
