<script setup lang="ts">
import type { ChatPromptInfo, ChatSessionState } from '../../../shared/chat/chat.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import type { ToolInfo } from '../../../shared/tools/tool-catalog.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import type uPlot from 'uplot'
import { isNil, isUndefined } from 'pxd/utils/is'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { outputRateOf, sameModel } from '../../../shared/chat/chat.js'
import { useAgentCopy } from '../../composables/agents/use-agent-copy.js'
import { useAgents } from '../../composables/agents/use-agents.js'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { useCurrentChatSession } from '../../composables/chat/session.js'
import { containerOf, containerRootsOf } from '../../composables/chat/state.js'
import { useChatContext } from '../../composables/chat/use-chat-context.js'
import { useSubagentUsage } from '../../composables/chat/use-subagent-usage.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { appSettings } from '../../composables/use-app-settings.js'
import { useMessageTime } from '../../composables/use-message-time.js'
import { useToolLabel } from '../../composables/use-tool-label.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import { contextTokensOf } from './context-composition.js'
import ContextCompositionChart from './ContextCompositionChart.vue'
import PanelToolbar from './PanelToolbar.vue'

// The composer's gauge at rest, plus what a compaction left behind. It reads the conversation by id
// because the panel lives beside the chat page, not inside it.
const props = defineProps<{ target: PanelTarget }>()

const { t, n, te } = useI18n()

const toolLabel = useToolLabel()
const containerNameOf = useContainerName()
const { nameOf: agentNameOf } = useAgentCopy()

const sessionId = computed(() => (props.target.kind === 'context' ? props.target.sessionId : ''))

const currentChat = useCurrentChatSession()
const liveState = computed(() => {
  const live = currentChat.value?.chat.value

  return live?.session.id === sessionId.value ? live : null
})
const loadedState = shallowRef<ChatSessionState | null>(null)
const state = computed(() => liveState.value ?? loadedState.value)

// The chat page already holds the open conversation; keep the last snapshot when navigating away
// so an open tab does not fetch the whole history again.
watch(liveState, (live, previous) => {
  if (live) {
    loadedState.value = null
  } else if (previous) {
    loadedState.value = previous
  }
})

const promptInfo = shallowRef<ChatPromptInfo | null>(null)
/** The live catalog, only for the copy a frozen tool name no longer carries. */
const catalogTools = shallowRef<ToolInfo[]>([])
const loading = shallowRef(false)
const failure = shallowRef('')

const session = computed(() => state.value?.session)
const entries = computed(() => session.value?.history.entries ?? [])

const { rows: subagentRows } = useSubagentUsage(() => sessionId.value)

const {
  limit,
  budget,
  used,
  percent,
  usage,
  cachePercentText,
  cost,
  conversationCost,
  toolCost,
  subagentCost,
  loadCatalogCosts,
  estimated,
} = useChatContext(
  () => session.value,
  () => chatCatalog.value.models,
  () => appSettings.value.chatCompaction,
  subagentRows,
)

watch(subagentRows, () => {
  if (subagentRows.value.length) {
    void loadCatalogCosts()
  }
})

const model = computed(() => session.value?.model)

const compositionSystemTokens = computed(() =>
  contextTokensOf(usage.value?.context, promptInfo.value ?? undefined),
)

const choice = computed(() => {
  const current = model.value

  return current ? chatCatalog.value.models.find((entry) => sameModel(entry, current)) : undefined
})

const providerName = computed(() => choice.value?.providerName ?? model.value?.providerId ?? '')
const modelName = computed(() => choice.value?.modelName ?? model.value?.modelId ?? '')

const container = computed(() => containerOf(session.value?.containerId))
const roots = computed(() => containerRootsOf(session.value?.containerId))
const workspaces = computed<SettingsWorkspace[]>(() => {
  const current = container.value

  return current && roots.value.length
    ? [{ id: current.id, name: current.name, roots: roots.value.map((root) => root.path) }]
    : []
})
const { rows: agentRows, loading: agentsLoading } = useAgents(workspaces)

const workspaceName = computed(() => (container.value ? containerNameOf(container.value) : ''))

const agentName = computed(() => {
  const id = session.value?.agentId

  if (!id) {
    return t('chat.agent.default')
  }

  const row = agentRows.value.find((entry) => entry.id === id && !entry.error)

  if (row) {
    return agentNameOf(row)
  }

  return agentsLoading.value ? t('chat.agent.loading') : t('chat.agent.deleted')
})

const promptBuilt = computed(() => Boolean(promptInfo.value?.systemPrompt))

const userCount = computed(() => entries.value.filter((message) => message.role === 'user').length)
const assistantCount = computed(
  () => entries.value.filter((message) => message.role === 'assistant').length,
)
const toolCallCount = shallowRef<number | null>(null)
let toolCallsToken = 0

const refreshToolCalls = async () => {
  const id = sessionId.value
  const token = (toolCallsToken += 1)
  const count = id && electronApi ? await electronApi.chat.toolCalls(id).catch(() => null) : null

  if (token === toolCallsToken) {
    toolCallCount.value = count
  }
}

const foldedCount = computed(() => {
  const point = session.value?.compaction

  return point ? entries.value.filter((message) => message.seq <= point.compactedSeq).length : 0
})

const inContextCount = computed(() =>
  session.value?.compaction ? entries.value.length - foldedCount.value : entries.value.length,
)

/** An absent count shows as an em dash; a provider reports whole tokens, so nothing is rounded here. */
const countText = (value?: number) => (isNil(value) ? '—' : n(value))

const timeText = useMessageTime()

interface PromptRow {
  name: string
  label: string
  description: string
}

/** A frozen name outlives its tool: the catalog copy is a bonus, never a requirement. */
const promptTools = computed<PromptRow[]>(() => {
  const known = new Map(catalogTools.value.map((tool) => [tool.name, tool]))

  return (promptInfo.value?.tools ?? []).map((name) => {
    const info = known.get(name)
    const key = `tools.${name}.description`

    return {
      name,
      label: toolLabel(name, info?.displayName),
      description: te(key) ? t(key) : (info?.description ?? ''),
    }
  })
})

const promptSkills = computed<PromptRow[]>(() =>
  (promptInfo.value?.skills ?? []).map((skill) => ({ ...skill, label: skill.name })),
)

interface PromptGroup {
  key: string
  heading: string
  rows: PromptRow[]
}

const promptGroups = computed<PromptGroup[]>(() => [
  {
    key: 'tools',
    heading: t('rightPanel.context.toolsHeading', { count: n(promptTools.value.length) }),
    rows: promptTools.value,
  },
  {
    key: 'skills',
    heading: t('rightPanel.context.skillsHeading', { count: n(promptSkills.value.length) }),
    rows: promptSkills.value,
  },
])

interface Stat {
  label: string
  value: string
  wide?: boolean
  title?: string
}

const overview = computed<Stat[]>(() => {
  const current = session.value

  if (!current) {
    return []
  }

  const stats: Stat[] = [
    {
      label: t('rightPanel.context.session'),
      value: current.title || t('chat.untitled'),
      wide: true,
      title: current.title,
    },
    {
      label: t('rightPanel.context.workspace'),
      value: workspaceName.value || '—',
      title: workspaceName.value || undefined,
    },
    {
      label: t('rightPanel.context.agent'),
      value: agentName.value,
      title: agentName.value,
    },
    { label: t('rightPanel.context.messages'), value: n(entries.value.length) },
    { label: t('rightPanel.context.provider'), value: providerName.value || '—' },
    { label: t('rightPanel.context.model'), value: modelName.value || '—' },
    { label: t('rightPanel.context.limit'), value: limit.value ? n(limit.value) : '—' },
    { label: t('rightPanel.context.used'), value: used.value ? n(used.value) : '—' },
    {
      label: t('rightPanel.context.percent'),
      value: limit.value > 0 ? `${percent.value.toFixed(1)}%` : '—',
    },
    { label: t('rightPanel.context.input'), value: countText(usage.value?.input) },
    { label: t('rightPanel.context.output'), value: countText(usage.value?.output) },
    {
      label: t('rightPanel.context.cache'),
      value: `${countText(usage.value?.cacheRead)} / ${countText(usage.value?.cacheWrite)}`,
    },
  ]

  if (!isNil(cachePercentText.value)) {
    stats.push({
      label: t('rightPanel.context.cacheHit'),
      value: `${cachePercentText.value}%`,
    })
  }

  stats.push(
    { label: t('rightPanel.context.userMessages'), value: n(userCount.value) },
    { label: t('rightPanel.context.assistantMessages'), value: n(assistantCount.value) },
    {
      label: t('rightPanel.context.toolCalls'),
      value: countText(toolCallCount.value ?? undefined),
    },
    { label: t('rightPanel.context.createdAt'), value: timeText(current.createdAt) },
    { label: t('rightPanel.context.updatedAt'), value: timeText(current.updatedAt) },
  )

  if (cost.value > 0) {
    stats.push(
      { label: t('rightPanel.context.cost'), value: n(cost.value, 'cost') },
      {
        label: t('rightPanel.context.conversationCost'),
        value: n(conversationCost.value, 'cost'),
      },
      { label: t('rightPanel.context.toolCost'), value: n(toolCost.value, 'cost') },
    )

    if (subagentCost.value > 0) {
      stats.push({
        label: t('rightPanel.context.subagentCost'),
        value: n(subagentCost.value, 'cost'),
      })
    }
  }

  return stats
})

const compactionStats = computed<Stat[]>(() => {
  const point = session.value?.compaction

  if (!point) {
    return []
  }

  return [
    { label: t('rightPanel.context.compactedAt'), value: timeText(point.compactedAt) },
    { label: t('rightPanel.context.folded'), value: n(foldedCount.value) },
    { label: t('rightPanel.context.estimatedTokens'), value: n(point.estimatedTokens) },
    { label: t('rightPanel.context.inContext'), value: n(inContextCount.value) },
  ]
})

const formatRate = (value: number) => n(value, 'tokens')
const formatLatency = (value: number) =>
  value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(1)}s`

const rateSeries = computed(() => [
  {
    label: t('rightPanel.context.tokenSpeedUnit'),
    color: 'var(--color-primary)',
    area: true,
    format: formatRate,
  },
  {
    label: t('rightPanel.context.tokenSpeedAverage'),
    color: 'var(--color-gray-500)',
    dashed: true,
    format: formatRate,
  },
  {
    label: t('rightPanel.context.ttft'),
    color: 'var(--color-amber-900)',
    axis: 'right' as const,
    format: formatLatency,
  },
  {
    label: t('rightPanel.context.ttftAverage'),
    color: 'var(--color-gray-500)',
    dashed: true,
    axis: 'right' as const,
    format: formatLatency,
  },
])

/** One point per second: two replies can land in the same second, and uPlot needs distinct x values. */
const rateChart = computed(() => {
  const buckets = new Map<
    number,
    { rate: number; rateCount: number; ttft: number; ttftCount: number }
  >()

  for (const message of entries.value) {
    const rate = outputRateOf(message)
    const ttft = message.ttftMs
    const second = Math.floor(Date.parse(message.createdAt) / 1000)

    if (Number.isNaN(second) || (isUndefined(rate) && isNil(ttft))) {
      continue
    }

    const bucket = buckets.get(second) ?? { rate: 0, rateCount: 0, ttft: 0, ttftCount: 0 }

    if (!isUndefined(rate)) {
      bucket.rate += rate
      bucket.rateCount += 1
    }

    if (!isNil(ttft)) {
      bucket.ttft += ttft
      bucket.ttftCount += 1
    }

    buckets.set(second, bucket)
  }

  const times = [...buckets.keys()].sort((left, right) => left - right)
  const rates = times.map((time) => {
    const bucket = buckets.get(time)!

    return bucket.rateCount ? bucket.rate / bucket.rateCount : null
  })
  const ttfts = times.map((time) => {
    const bucket = buckets.get(time)!

    return bucket.ttftCount ? bucket.ttft / bucket.ttftCount : null
  })

  // Each reply counts the same, however long it streamed for, so this is a mean of speeds rather
  // than a speed of the whole session.
  const meanOf = (values: (number | null)[]) => {
    const present = values.filter((value): value is number => typeof value === 'number')

    return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null
  }

  const rateMean = meanOf(rates)
  const ttftMean = meanOf(ttfts)

  return [
    times,
    rates,
    times.map(() => rateMean),
    ttfts,
    times.map(() => ttftMean),
  ] as uPlot.AlignedData
})

let generation = 0

/** Read once per tab: a tool's copy does not change within a conversation. */
const loadTools = async () => {
  try {
    catalogTools.value = (await electronApi?.tools.list()) ?? []
  } catch {
    // The copy is a bonus; the frozen names still list without it
    catalogTools.value = []
  }
}

const load = async () => {
  const id = sessionId.value
  const token = ++generation

  if (!id) {
    loadedState.value = null
    promptInfo.value = null

    return
  }

  const live = liveState.value

  loading.value = !live && !loadedState.value
  failure.value = ''

  try {
    const [next, prompt] = await Promise.all([
      live ? Promise.resolve(null) : electronApi?.chat.get(id),
      electronApi?.chat.prompt(id),
    ])

    if (token !== generation) {
      return
    }

    if (!live && !liveState.value) {
      if (!next) {
        loadedState.value = null
        promptInfo.value = null
        failure.value = t('rightPanel.context.gone')

        return
      }

      loadedState.value = next
    }

    promptInfo.value = prompt ?? null

    // Prices the conversation's own models, the way the composer's popover does
    void loadCatalogCosts()
  } catch (cause) {
    if (token === generation) {
      failure.value = errorText(cause)
    }
  } finally {
    if (token === generation) {
      loading.value = false
    }
  }
}

let stopEvents: (() => void) | undefined
let refreshTimer: ReturnType<typeof setTimeout> | undefined
let toolCallsPending = false

/** A run reports every delta; the numbers only change when a message or the session does. */
const scheduleRefresh = () => {
  if (!isNil(refreshTimer)) {
    return
  }

  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    void load()

    if (toolCallsPending) {
      toolCallsPending = false
      void refreshToolCalls()
    }
  }, 400)
}

onMounted(() => {
  void load()
  void loadTools()
  void refreshToolCalls()

  stopEvents = electronApi?.chat.onEvent((event) => {
    if (event.type !== 'session' && event.type !== 'messages' && event.type !== 'run') {
      return
    }

    if (event.sessionId === sessionId.value) {
      if (event.type === 'messages') {
        toolCallsPending = true
      }

      scheduleRefresh()
    }
  })
})

onBeforeUnmount(() => {
  generation += 1
  toolCallsToken += 1
  toolCallsPending = false
  clearTimeout(refreshTimer)
  stopEvents?.()
})
</script>

<template>
  <div class="size-full flex flex-col">
    <PanelToolbar
      :title="session ? session.title || t('chat.untitled') : ''"
      :busy="loading"
      :wrap="false"
      @refresh="
        load();
        refreshToolCalls()
      "
    />

    <div v-if="loading && !session" class="flex-1 flex items-center justify-center">
      <PSpinner />
    </div>

    <PAlert v-else-if="failure" variant="error" class="m-2" :text="failure" />

    <PScrollArea
      v-else-if="session"
      class="flex-1 min-h-0"
      content-class="p-4 pbe-16"
      fader-direction="vertical"
    >
      <dl class="grid grid-cols-2 gap-4 text-xs">
        <div v-for="stat in overview" :key="stat.label" :class="stat.wide ? 'col-span-2' : ''">
          <dt class="text-foreground-secondary">{{ stat.label }}</dt>
          <dd class="break-words text-sm tabular-nums text-foreground" :title="stat.title">
            {{ stat.value }}
          </dd>
        </div>
      </dl>

      <p v-if="estimated" class="mbs-3 text-xs text-foreground-secondary">
        {{ t('chat.context.estimated') }}
      </p>

      <template v-if="compactionStats.length">
        <h2 class="mbs-4 mbe-1 text-xs text-foreground">
          {{ t('rightPanel.context.compaction') }}
        </h2>

        <dl class="grid grid-cols-2 gap-4 text-xs">
          <div v-for="stat in compactionStats" :key="stat.label">
            <dt class="text-foreground-secondary">{{ stat.label }}</dt>
            <dd class="break-words text-sm tabular-nums text-foreground">
              {{ stat.value }}
            </dd>
          </div>
        </dl>
      </template>

      <div v-if="budget" class="mbs-4 space-y-2.5">
        <dl class="grid grid-cols-2 gap-3 text-xs">
          <div>
            <dt class="text-foreground-secondary">{{ t('rightPanel.context.compactionAuto') }}</dt>
            <dd class="text-sm text-foreground">
              {{
                budget.autoEnabled === false
                  ? t('rightPanel.context.compactionOff')
                  : t('rightPanel.context.compactionOn')
              }}
            </dd>
          </div>
          <div>
            <dt class="text-foreground-secondary">
              {{ t('rightPanel.context.compactionTrigger') }}
            </dt>
            <dd class="text-sm tabular-nums text-foreground">
              {{ countText(budget.trigger) }}
            </dd>
          </div>
          <div>
            <dt class="text-foreground-secondary">
              {{ t('rightPanel.context.compactionBackground') }}
            </dt>
            <dd class="text-sm tabular-nums text-foreground">
              {{
                budget.backgroundTrigger && budget.backgroundTrigger > 0
                  ? countText(budget.backgroundTrigger)
                  : t('rightPanel.context.compactionOff')
              }}
            </dd>
          </div>
          <div>
            <dt class="text-foreground-secondary">
              {{ t('rightPanel.context.compactionTarget') }}
            </dt>
            <dd class="text-sm tabular-nums text-foreground">
              {{ countText(budget.target) }}
            </dd>
          </div>
        </dl>
      </div>

      <template v-if="promptInfo">
        <template v-if="promptBuilt">
          <div v-for="group in promptGroups" :key="group.key" class="mbs-4">
            <h2 class="mbe-1 text-xs text-foreground-secondary">{{ group.heading }}</h2>

            <div v-if="group.rows.length" class="flex flex-wrap gap-1">
              <template v-for="row in group.rows" :key="row.name">
                <PTag
                  variant="gray-subtle"
                  :title="row.description"
                  class="font-normal cursor-default"
                >
                  {{ row.label
                  }}<span v-if="row.label !== row.name" class="text-foreground-secondary font-mono"
                    >({{ row.name }})</span
                  >
                </PTag>
              </template>
            </div>

            <p v-else class="text-xs text-foreground-secondary">—</p>
          </div>
        </template>

        <div class="mbs-4">
          <h2 class="mbe-1 text-xs text-foreground-secondary">
            {{ t('rightPanel.context.systemPrompt') }}
          </h2>

          <textarea
            readonly
            :rows="8"
            :value="promptInfo.systemPrompt"
            class="font-mono w-full min-h-12 p-2 bg-background-200 outline-none self-focus-ring text-[0.8125rem] border rounded-lg"
            :aria-label="t('rightPanel.context.systemPrompt')"
            :placeholder="t('rightPanel.context.systemPromptEmpty')"
          />
        </div>
      </template>

      <div class="mbs-4">
        <h2 class="mbe-1 text-xs text-foreground-secondary">
          {{ t('rightPanel.context.tokenSpeed') }}
        </h2>

        <TimeSeriesChart
          v-if="rateChart[0].length"
          :data="rateChart"
          :series="rateSeries"
          :format-value="formatRate"
          :height="180"
        />

        <p v-else class="text-xs text-foreground-secondary">
          {{ t('rightPanel.context.tokenEmpty') }}
        </p>
      </div>

      <div class="mbs-4">
        <h2 class="mbe-1 text-xs text-foreground-secondary">
          {{ t('rightPanel.context.composition') }}
        </h2>

        <ContextCompositionChart
          :messages="session.messages"
          :system-prompt-tokens="compositionSystemTokens"
          :prompt-update="promptInfo?.updates ?? null"
          :prompt-update-seq="promptInfo?.updateSeq ?? null"
          :compaction="session.compaction"
        />
      </div>
    </PScrollArea>
  </div>
</template>
