<script setup lang="ts">
import type { ChatUsageOverview } from '../../../shared/chat/chat.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import PActiveGraph from 'pxd/components/active-graph'
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { modelValueOf } from '../../../shared/chat/chat.js'
import { containerOf } from '../../composables/chat/state.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { usePanesContext } from '../../contexts/panes.js'
import { electronApi } from '../../ipc/electron-api.js'
import TimeSeriesChart from '../common/TimeSeriesChart.vue'
import PanelToolbar from './PanelToolbar.vue'
import {
  cacheHitRateOf,
  conversationUsage,
  dailySeries,
  dailyUsage,
  dayTimestamp,
  dayWindow,
  groupUsage,
  sumUsage,
  tokenTotalOf,
  useUsageFilter,
} from './use-usage-filter.js'

defineProps<{ target: PanelTarget }>()

const { t, n } = useI18n()
const { panel } = usePanesContext()
const containerName = useContainerName()

const workspaceNameOf = (containerId: string) => {
  const container = containerOf(containerId)

  return (container ? containerName(container) : '') || containerId
}

const percentText = (value: number) => `${(Math.floor(value * 1000 + 1e-9) / 10).toFixed(1)}%`

const loading = shallowRef(false)
const failure = shallowRef('')
const data = shallowRef<ChatUsageOverview | null>(null)
const sessions = computed(() => data.value?.sessions ?? [])
const entries = computed(() => data.value?.entries ?? [])
const { range, bounds, visible, dayFiltered, selectedDay, toggleDay, clearDay, graphKey } =
  useUsageFilter(entries)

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

const totals = computed(() => sumUsage(dayFiltered.value))
const totalTokens = computed(() => tokenTotalOf(totals.value))
const conversations = computed(() => conversationUsage(dayFiltered.value, sessions.value))
const sessionCount = computed(() => conversations.value.length)
const cacheHitRate = computed(() => cacheHitRateOf(totals.value))
const cacheHitText = computed(() => {
  const rate = cacheHitRate.value

  return rate === undefined ? '—' : percentText(rate)
})

const composition = computed(() => {
  const usage = totals.value
  const tokens = totalTokens.value
  const parts = [
    { key: 'input', label: t('rightPanel.usage.tokens.input'), tokens: usage.input },
    { key: 'output', label: t('rightPanel.usage.tokens.output'), tokens: usage.output },
    { key: 'cacheRead', label: t('rightPanel.usage.tokens.cacheRead'), tokens: usage.cacheRead },
    { key: 'cacheWrite', label: t('rightPanel.usage.tokens.cacheWrite'), tokens: usage.cacheWrite },
  ]

  return parts.map((part) => ({
    ...part,
    share: tokens > 0 ? part.tokens / tokens : 0,
  }))
})

const graphBounds = dayWindow(180)
const activity = computed(() => dailyUsage(entries.value))

const activityData = computed(() =>
  [...activity.value].flatMap(([date, usage]) => {
    if (date < graphBounds.start || date > graphBounds.end || usage.cost <= 0) {
      return []
    }

    return [{ date, count: Math.max(1, Math.round(usage.cost * 10_000)) }]
  }),
)

// PActiveGraph paints by integer count thresholds, so cost is scaled to whole units of $0.0001 and the
// busiest day anchors the darkest step.
const graphColors = computed(() => {
  const busiest = activityData.value.reduce((max, entry) => Math.max(max, entry.count), 1)
  const steps = 5
  const palette = [
    'var(--color-green-500)',
    'var(--color-green-600)',
    'var(--color-green-700)',
    'var(--color-green-800)',
    'var(--color-green-900)',
  ]
  const colors: Record<string, string> = { 0: 'var(--color-gray-alpha-200)' }

  for (let index = 0; index < steps; index += 1) {
    const threshold = String(1 + Math.round(((busiest - 1) * index) / (steps - 1)))

    if (!(threshold in colors)) {
      colors[threshold] = palette[index]!
    }
  }

  if (busiest > 1) {
    colors[String(busiest)] = palette[steps - 1]!
  }

  return colors
})

const activityText = (date: string) => {
  const usage = activity.value.get(date)

  return usage
    ? t('rightPanel.usage.dayTooltip', {
        date,
        cost: n(usage.cost, 'cost'),
        tokens: n(tokenTotalOf(usage), 'tokens'),
      })
    : date
}

const formatCost = (value: number) => n(value, 'cost')
const formatTokens = (value: number) => n(value, 'tokens')

const trendSeries = computed(() => [
  {
    label: t('rightPanel.usage.costSeries'),
    color: 'var(--color-primary)',
    area: true,
    format: formatCost,
  },
  {
    label: t('rightPanel.usage.tokenSeries'),
    color: 'var(--color-blue-700)',
    axis: 'right' as const,
    format: formatTokens,
  },
])

const trendChart = computed(() => {
  const points = dailySeries(visible.value, bounds.value)

  return [
    points.map((point) => dayTimestamp(point.date)),
    points.map((point) => point.cost),
    points.map((point) => point.tokens),
  ] as [number[], number[], number[]]
})

const sessionsById = computed(() => new Map(sessions.value.map((session) => [session.id, session])))

const models = computed(() =>
  groupUsage(dayFiltered.value, (entry) => ({
    key: modelValueOf(entry.model),
    label: entry.modelName || entry.model.modelId || t('rightPanel.usage.unknownModel'),
    detail: entry.providerName,
  })),
)

const workspaces = computed(() =>
  groupUsage(dayFiltered.value, (entry) => {
    const containerId = sessionsById.value.get(entry.sessionId)?.containerId ?? ''

    return { key: containerId, label: workspaceNameOf(containerId), detail: '' }
  }),
)

const sortBy = shallowRef<'cost' | 'tokens'>('cost')

const sortOptions = computed(() => [
  { label: t('rightPanel.usage.sort.cost'), value: 'cost' },
  { label: t('rightPanel.usage.sort.tokens'), value: 'tokens' },
])

const leaderboard = computed(() =>
  [...conversations.value].sort((left, right) =>
    sortBy.value === 'tokens' ? right.tokens - left.tokens : right.cost - left.cost,
  ),
)

const expanded = shallowRef<ReadonlySet<string>>(new Set())

const toggleExpanded = (id: string) => {
  const next = new Set(expanded.value)

  if (next.has(id)) {
    next.delete(id)
  } else {
    next.add(id)
  }

  expanded.value = next
}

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
      content-class="px-6 pbs-4 pbe-12"
      fader-direction="vertical"
    >
      <div class="@container mx-auto w-full max-w-5xl space-y-6">
        <div class="max-w-124 mx-auto space-y-2">
          <PSegmented v-model="range" full-width :options="rangeOptions" />

          <div v-if="selectedDay" class="flex items-center justify-between text-xs">
            <span class="tabular-nums text-foreground">{{ selectedDay }}</span>
            <button
              type="button"
              class="cursor-pointer outline-none self-focus-ring underline decoration-dotted"
              @click="clearDay"
            >
              {{ t('rightPanel.usage.clearDay') }}
            </button>
          </div>
        </div>

        <!-- One grid for the page: four tracks when wide (each stat fills one, the two chart sections
             take two), two tracks when narrow so the sections stack and the stats read two per row.
             The heatmap scrolls inside its own cell when the panel is too narrow to hold it. -->
        <div class="grid grid-cols-2 gap-6 @3xl:grid-cols-4">
          <section class="col-span-2 min-w-0">
            <h2 class="mbe-2 text-xs text-foreground-secondary">
              {{ t('rightPanel.usage.activity') }}
            </h2>

            <div class="overflow-x-auto scrollbar-none">
              <div class="mx-auto w-fit">
                <PTooltip
                  position="top"
                  trigger-selector="[data-date]"
                  :interactive="false"
                  max-width="320"
                >
                  <PActiveGraph
                    :key="graphKey"
                    class="w-fit"
                    :data="activityData"
                    :colors="graphColors"
                    :legend="true"
                    :transpose="false"
                    :tooltip="false"
                    :start-date="graphBounds.start"
                    :end-date="graphBounds.end"
                    @change="toggleDay"
                  />

                  <template #content="{ activeTrigger }">
                    {{ activeTrigger ? activityText(activeTrigger.dataset.date ?? '') : '' }}
                  </template>
                </PTooltip>
              </div>
            </div>
          </section>

          <section class="col-span-2 min-w-0">
            <h2 class="mbe-2 text-xs text-foreground-secondary">
              {{ t('rightPanel.usage.trend') }}
            </h2>

            <TimeSeriesChart
              :data="trendChart"
              :series="trendSeries"
              :format-value="formatCost"
              :height="160"
            />
          </section>

          <dl class="contents text-xs">
            <div>
              <dt class="text-foreground-secondary">{{ t('rightPanel.usage.totalCost') }}</dt>
              <dd class="tabular-nums text-sm text-foreground">{{ n(totals.cost, 'cost') }}</dd>
            </div>
            <div>
              <dt class="text-foreground-secondary">{{ t('rightPanel.usage.totalTokens') }}</dt>
              <dd class="tabular-nums text-sm text-foreground">{{ n(totalTokens, 'tokens') }}</dd>
            </div>
            <div>
              <dt class="text-foreground-secondary">{{ t('rightPanel.usage.cacheHit') }}</dt>
              <dd class="tabular-nums text-sm text-foreground">{{ cacheHitText }}</dd>
            </div>
            <div>
              <dt class="text-foreground-secondary">{{ t('rightPanel.usage.sessions') }}</dt>
              <dd class="tabular-nums text-sm text-foreground">{{ n(sessionCount) }}</dd>
            </div>
            <div v-for="part in composition" :key="part.key" class="min-w-0">
              <dt class="truncate text-foreground-secondary">{{ part.label }}</dt>
              <dd class="tabular-nums text-sm text-foreground">
                {{ n(part.tokens, 'tokens') }}
                <span class="text-xs text-foreground-secondary"
                  >· {{ percentText(part.share) }}</span
                >
              </dd>
            </div>
          </dl>

          <section v-if="models.length" class="col-span-2 min-w-0 @3xl:[contain:inline-size]">
            <h2 class="mbe-2 text-xs text-foreground-secondary">
              {{ t('rightPanel.usage.models') }}
            </h2>

            <ol class="flex flex-col gap-1">
              <li
                v-for="group in models"
                :key="group.key"
                class="flex items-center gap-2 py-1 text-xs"
              >
                <span class="min-w-0 flex-1 flex flex-col">
                  <span class="truncate text-sm">{{ group.label }}</span>
                  <span v-if="group.detail" class="truncate text-foreground-secondary">
                    {{ group.detail }}
                  </span>
                </span>
                <span class="shrink-0 flex flex-col items-end tabular-nums">
                  <span class="text-foreground">{{ n(group.cost, 'cost') }}</span>
                  <span class="text-foreground-secondary">{{ n(group.tokens, 'tokens') }}</span>
                </span>
              </li>
            </ol>
          </section>

          <section v-if="workspaces.length" class="col-span-2 min-w-0 @3xl:[contain:inline-size]">
            <h2 class="mbe-2 text-xs text-foreground-secondary">
              {{ t('rightPanel.usage.workspaces') }}
            </h2>

            <ol class="flex flex-col gap-1">
              <li
                v-for="group in workspaces"
                :key="group.key"
                class="flex items-center gap-2 py-1 text-xs"
              >
                <span class="min-w-0 flex-1 flex flex-col">
                  <span class="truncate text-sm">{{ group.label }}</span>
                </span>
                <span class="shrink-0 flex flex-col items-end tabular-nums">
                  <span class="text-foreground">{{ n(group.cost, 'cost') }}</span>
                  <span class="text-foreground-secondary">{{ n(group.tokens, 'tokens') }}</span>
                </span>
              </li>
            </ol>
          </section>

          <section v-if="leaderboard.length" class="col-span-2 @3xl:col-span-4">
            <h2
              class="mbe-2 flex items-center justify-between gap-2 text-xs text-foreground-secondary"
            >
              <span>{{ t('rightPanel.usage.leaderboard') }}</span>
              <PSegmented v-model="sortBy" :options="sortOptions" />
            </h2>

            <ol
              class="flex flex-col gap-1 @3xl:grid @3xl:grid-cols-2 @3xl:items-start @3xl:gap-x-6"
            >
              <li
                v-for="(entry, index) in leaderboard"
                :key="entry.session.id"
                class="min-w-0 text-xs"
              >
                <div
                  class="-mx-2 flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 hover:bg-background-hover"
                  @click="openSession(entry.session.id, entry.session.title)"
                >
                  <button
                    v-if="entry.subagents.length"
                    type="button"
                    class="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-foreground-secondary outline-none self-focus-ring"
                    :aria-expanded="expanded.has(entry.session.id)"
                    :aria-label="
                      t('rightPanel.usage.subagentsOf', {
                        title: entry.session.title || t('chat.untitled'),
                      })
                    "
                    :title="
                      t('rightPanel.usage.subagentsOf', {
                        title: entry.session.title || t('chat.untitled'),
                      })
                    "
                    @click.stop="toggleExpanded(entry.session.id)"
                  >
                    <ITablerChevronRight
                      class="size-3 transition-transform"
                      :class="{ 'rotate-90': expanded.has(entry.session.id) }"
                    />
                  </button>
                  <span v-else class="size-4 shrink-0" aria-hidden="true" />

                  <button
                    type="button"
                    class="min-w-0 flex-1 flex flex-col text-left outline-none self-focus-ring cursor-pointer"
                    :title="entry.session.title"
                    @click.stop="openSession(entry.session.id, entry.session.title)"
                  >
                    <span class="truncate text-sm">{{
                      entry.session.title || t('chat.untitled')
                    }}</span>
                    <span class="min-w-0 flex items-center gap-1 text-foreground-secondary">
                      <span class="min-w-0 truncate">
                        <span class="tabular-nums">{{ index + 1 }}</span>
                        <span v-if="workspaceNameOf(entry.session.containerId)">
                          · {{ workspaceNameOf(entry.session.containerId) }}
                        </span>
                        <template v-if="entry.subagents.length">
                          ·
                          {{
                            t('rightPanel.usage.subagentCount', { count: entry.subagents.length })
                          }}
                        </template>
                      </span>
                      <ITablerArchive
                        v-if="entry.session.archived"
                        class="size-3 shrink-0"
                        :title="t('rightPanel.usage.archived')"
                      />
                    </span>
                  </button>

                  <span class="shrink-0 flex flex-col items-end tabular-nums">
                    <span class="text-foreground">{{ n(entry.cost, 'cost') }}</span>
                    <span class="text-foreground-secondary">{{ n(entry.tokens, 'tokens') }}</span>
                  </span>
                </div>

                <ul
                  v-if="entry.subagents.length && expanded.has(entry.session.id)"
                  class="ms-2 flex flex-col gap-0.5 border-s ps-2"
                >
                  <li v-for="child in entry.subagents" :key="child.session.id" class="min-w-0">
                    <button
                      type="button"
                      class="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-0.5 text-left outline-none self-focus-ring hover:bg-background-hover"
                      :title="child.session.title"
                      @click="openSession(child.session.id, child.session.title)"
                    >
                      <span
                        class="min-w-0 flex-1 truncate text-foreground-secondary"
                        :style="{ paddingInlineStart: `${(child.depth - 1) * 10}px` }"
                      >
                        {{ child.session.title || t('chat.untitled') }}
                      </span>
                      <span class="shrink-0 flex flex-col items-end tabular-nums">
                        <span class="text-foreground">{{ n(child.cost, 'cost') }}</span>
                        <span class="text-foreground-secondary">{{
                          n(child.tokens, 'tokens')
                        }}</span>
                      </span>
                    </button>
                  </li>
                </ul>
              </li>
            </ol>
          </section>
        </div>
      </div>
    </PScrollArea>
  </div>
</template>
