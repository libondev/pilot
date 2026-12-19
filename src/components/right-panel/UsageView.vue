<script setup lang="ts">
import type { ChatUsageOverview } from '../../../shared/chat/chat.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import PActiveGraph from 'pxd/components/active-graph'
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { containerOf } from '../../composables/chat/state.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi } from '../../ipc/electron-api.js'
import PanelToolbar from './PanelToolbar.vue'
import { dayOf, dayWindow, useUsageFilter } from './use-usage-filter.js'

defineProps<{ target: PanelTarget }>()

const { t, n } = useI18n()
const { panel } = usePanesContext()
const containerName = useContainerName()

const workspaceNameOf = (containerId: string) => {
  const container = containerOf(containerId)

  return container ? containerName(container) : ''
}

const loading = shallowRef(false)
const failure = shallowRef('')
const data = shallowRef<ChatUsageOverview | null>(null)
const sessions = computed(() => data.value?.sessions ?? [])
const { range, visible, selectedDay, toggleDay, clearDay, graphKey } = useUsageFilter(sessions)

const rangeOptions = computed(() => [
  { label: t('rightPanel.usage.range.7d'), value: '7d' },
  { label: t('rightPanel.usage.range.30d'), value: '30d' },
  { label: t('rightPanel.usage.range.90d'), value: '90d' },
  { label: t('rightPanel.usage.range.180d'), value: '180d' },
])

let loadGeneration = 0

const load = async () => {
  if (!electronApi?.chat?.usageOverview) {
    return
  }

  const generation = ++loadGeneration

  loading.value = true
  failure.value = ''

  try {
    const next = await electronApi.chat.usageOverview()

    if (generation === loadGeneration) {
      data.value = next
    }
  } catch (error) {
    if (generation === loadGeneration) {
      failure.value = error instanceof Error ? error.message : String(error)
    }
  } finally {
    if (generation === loadGeneration) {
      loading.value = false
    }
  }
}

const graphBounds = dayWindow(180)

const totalCost = computed(() => visible.value.reduce((sum, entry) => sum + entry.cost, 0))

const totalTokens = computed(() =>
  visible.value.reduce(
    (sum, entry) => sum + entry.input + entry.output + entry.cacheRead + entry.cacheWrite,
    0,
  ),
)

const graphData = computed(() => {
  const counts = new Map<string, number>()

  for (const entry of sessions.value) {
    const day = dayOf(entry.createdAt)

    if (day < graphBounds.start || day > graphBounds.end) {
      continue
    }

    counts.set(day, (counts.get(day) ?? 0) + 1)
  }

  return [...counts].map(([date, count]) => ({ date, count }))
})

// PActiveGraph's built-in scale starts at 5, so a day with one to four chats would paint as the
// zero colour. One chat per day is the common case, so the scale starts at 1 and the top step is
// the busiest day: any day with a chat is coloured, the busiest gets the darkest shade.
const graphColors = computed(() => {
  const busiest = graphData.value.reduce((max, entry) => Math.max(max, entry.count), 1)
  const steps = 5
  const colors: Record<string, string> = { 0: 'var(--color-gray-alpha-200)' }
  const palette = [
    'var(--color-green-500)',
    'var(--color-green-600)',
    'var(--color-green-700)',
    'var(--color-green-800)',
    'var(--color-green-900)',
  ]

  for (let index = 0; index < steps; index += 1) {
    const level = 1 + Math.round(((busiest - 1) * index) / (steps - 1))

    colors[String(level)] = palette[index]!
  }

  return colors
})

const dayFiltered = computed(() =>
  selectedDay.value
    ? sessions.value.filter((entry) => dayOf(entry.createdAt) === selectedDay.value)
    : visible.value,
)

const leaderboard = computed(() =>
  [...dayFiltered.value].sort((a, b) => b.cost - a.cost).slice(0, 10),
)

const openSession = (id: string, title: string) => {
  panel.open({ kind: 'context', sessionId: id, title: title || t('chat.untitled') })
}

let releaseCatalog: (() => void) | undefined

onMounted(() => {
  void load()

  releaseCatalog = electronApi?.models.onCatalogUpdated(() => {
    void load()
  })
})

onBeforeUnmount(() => {
  releaseCatalog?.()
})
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
      <div class="space-y-4">
        <div class="max-w-124 mx-auto">
          <PSegmented v-model="range" full-width size="sm" :options="rangeOptions" />
        </div>

        <dl class="max-w-120 mx-auto grid grid-cols-3 gap-4 text-xs">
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
          <h2 class="mbe-2 max-w-120 mx-auto text-xs text-foreground-secondary">
            {{ t('rightPanel.usage.activity') }}
          </h2>
          <!-- The graph sizes itself; its tooltip is absolutely positioned and clipped by any scroll
               box, so the padding keeps a tooltip on the first row or the last column inside it. -->
          <div class="overflow-x-auto scrollbar-none p-4 -m-4">
            <PActiveGraph
              :key="graphKey"
              class="mx-auto w-fit"
              :data="graphData"
              :colors="graphColors"
              :legend="true"
              :transpose="false"
              :start-date="graphBounds.start"
              :end-date="graphBounds.end"
              @change="toggleDay"
            />
          </div>
        </section>

        <section v-if="selectedDay || leaderboard.length" class="max-w-120 mx-auto">
          <h2 class="mbe-2 flex items-center gap-2 text-xs text-foreground-secondary">
            <span>{{ t('rightPanel.usage.leaderboard') }}</span>
            <span v-if="selectedDay" class="tabular-nums text-foreground">
              {{ selectedDay }}
            </span>
            <button
              v-if="selectedDay"
              type="button"
              class="cursor-pointer outline-none self-focus-ring underline decoration-dotted"
              @click="clearDay"
            >
              {{ t('rightPanel.usage.clearDay') }}
            </button>
          </h2>

          <ol class="max-w-120 mx-auto flex flex-col gap-1">
            <li
              v-for="(entry, index) in leaderboard"
              :key="entry.id"
              class="flex items-center gap-2 rounded-md py-1 px-1.5 text-xs cursor-pointer hover:bg-background-hover"
              @click="openSession(entry.id, entry.title)"
            >
              <span class="w-4 shrink-0 text-right tabular-nums text-foreground-secondary">
                {{ index + 1 }}
              </span>
              <button
                type="button"
                class="min-w-0 flex-1 flex flex-col text-left outline-none self-focus-ring cursor-pointer"
                :title="entry.title"
              >
                <span class="truncate text-sm">{{ entry.title || t('chat.untitled') }}</span>
                <span
                  v-if="workspaceNameOf(entry.containerId)"
                  class="truncate text-foreground-secondary"
                >
                  {{ workspaceNameOf(entry.containerId) }}
                </span>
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
