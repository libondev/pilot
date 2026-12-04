<script setup lang="ts">
import type { ChatPromptInfo, ChatSessionState } from '../../../shared/chat/chat.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { sameModel } from '../../../shared/chat/chat.js'
import { chatCatalog } from '../../composables/chat/catalog.js'
import { useChatContext } from '../../composables/chat/use-chat-context.js'
import { useMessageTime } from '../../composables/use-message-time.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import PanelToolbar from './PanelToolbar.vue'

// The composer's gauge at rest, plus what a compaction left behind. It reads the conversation by id
// because the panel lives beside the chat page, not inside it.
const props = defineProps<{ target: PanelTarget }>()

const { t, n } = useI18n()

const sessionId = computed(() => (props.target.kind === 'context' ? props.target.sessionId : ''))

const state = ref<ChatSessionState | null>(null)
const promptInfo = ref<ChatPromptInfo | null>(null)
const loading = ref(false)
const failure = ref('')

const session = computed(() => state.value?.session)
const messages = computed(() => session.value?.messages ?? [])

const { limit, used, percent, usage, cachePercent, cost, loadCatalogCosts, estimated } =
  useChatContext(
    () => session.value,
    () => chatCatalog.value.models,
  )

const model = computed(() => session.value?.model)

const choice = computed(() => {
  const current = model.value

  return current ? chatCatalog.value.models.find((entry) => sameModel(entry, current)) : undefined
})

const providerName = computed(() => choice.value?.providerName ?? model.value?.providerId ?? '')
const modelName = computed(() => choice.value?.modelName ?? model.value?.modelId ?? '')

const promptBuilt = computed(() => Boolean(promptInfo.value?.systemPrompt))

const userCount = computed(() => messages.value.filter((message) => message.role === 'user').length)
const assistantCount = computed(
  () => messages.value.filter((message) => message.role === 'assistant').length,
)
const toolCallCount = computed(() =>
  messages.value.reduce(
    (total, message) =>
      total + (message.parts ?? []).filter((part) => part.type === 'tool').length,
    0,
  ),
)

const foldedCount = computed(() => {
  const point = session.value?.compaction

  return point ? messages.value.filter((message) => message.seq <= point.compactedSeq).length : 0
})

const inContextCount = computed(() =>
  session.value?.compaction ? messages.value.length - foldedCount.value : messages.value.length,
)

/** An absent count shows as an em dash; a provider reports whole tokens, so nothing is rounded here. */
const countText = (value?: number) => (value === undefined ? '—' : n(value))

const timeText = useMessageTime()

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
    { label: t('rightPanel.context.messages'), value: n(messages.value.length) },
    { label: t('rightPanel.context.provider'), value: providerName.value || '—' },
    { label: t('rightPanel.context.model'), value: modelName.value || '—' },
    {
      label: t('rightPanel.context.tools'),
      value: promptBuilt.value ? n(promptInfo.value?.tools.length ?? 0) : '—',
    },
    {
      label: t('rightPanel.context.skills'),
      value: promptBuilt.value ? n(promptInfo.value?.skills ?? 0) : '—',
    },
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

  if (cachePercent.value !== undefined) {
    stats.push({
      label: t('rightPanel.context.cacheHit'),
      value: `${cachePercent.value.toFixed(1)}%`,
    })
  }

  stats.push(
    { label: t('rightPanel.context.userMessages'), value: n(userCount.value) },
    { label: t('rightPanel.context.assistantMessages'), value: n(assistantCount.value) },
    { label: t('rightPanel.context.toolCalls'), value: n(toolCallCount.value) },
    { label: t('rightPanel.context.createdAt'), value: timeText(current.createdAt) },
    { label: t('rightPanel.context.updatedAt'), value: timeText(current.updatedAt) },
  )

  if (cost.value > 0) {
    stats.push({ label: t('rightPanel.context.cost'), value: n(cost.value, 'cost') })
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

let generation = 0

const load = async () => {
  const id = sessionId.value
  const token = ++generation

  if (!id) {
    state.value = null
    promptInfo.value = null

    return
  }

  loading.value = !state.value
  failure.value = ''

  try {
    const [next, prompt] = await Promise.all([
      electronApi?.chat.get(id),
      electronApi?.chat.prompt(id),
    ])

    if (token !== generation) {
      return
    }

    if (!next) {
      state.value = null
      promptInfo.value = null
      failure.value = t('rightPanel.context.gone')

      return
    }

    state.value = next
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

/** A run reports every delta; the numbers only change when a message or the session does. */
const scheduleRefresh = () => {
  if (refreshTimer !== undefined) {
    return
  }

  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    void load()
  }, 400)
}

onMounted(() => {
  void load()

  stopEvents = electronApi?.chat.onEvent((event) => {
    if (event.type !== 'session' && event.type !== 'messages' && event.type !== 'run') {
      return
    }

    if (event.sessionId === sessionId.value) {
      scheduleRefresh()
    }
  })
})

onBeforeUnmount(() => {
  generation += 1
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
      @refresh="load()"
    />

    <div v-if="loading && !session" class="flex-1 flex items-center justify-center">
      <PSpinner />
    </div>

    <PNote v-else-if="failure" variant="error" class="m-2" :text="failure" />

    <PScrollable
      v-else-if="session"
      class="flex-1 min-h-0"
      content-class="p-4"
      fader-direction="vertical"
    >
      <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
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
        <h2 class="mbs-5 mbe-2 text-xs font-medium text-foreground">
          {{ t('rightPanel.context.compaction') }}
        </h2>

        <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
          <div v-for="stat in compactionStats" :key="stat.label">
            <dt class="text-foreground-secondary">{{ stat.label }}</dt>
            <dd class="break-words text-sm tabular-nums text-foreground">
              {{ stat.value }}
            </dd>
          </div>
        </dl>
      </template>

      <template v-if="promptInfo">
        <div>
          <h2 class="mbs-3 mbe-1 text-xs text-foreground-secondary">
            {{ t('rightPanel.context.systemPrompt') }}
          </h2>

          <textarea
            readonly
            :rows="8"
            :value="promptInfo.systemPrompt"
            class="font-mono w-full p-2 bg-background-200 outline-none self-focus-ring text-[0.8125rem] border rounded-lg"
            :aria-label="t('rightPanel.context.systemPrompt')"
            :placeholder="t('rightPanel.context.systemPromptEmpty')"
          />
        </div>
      </template>
    </PScrollable>
  </div>
</template>
