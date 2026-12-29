<script setup lang="ts">
import type {
  SubagentActivity,
  SubagentActivityKind,
  SubagentTimeline,
} from '../../../shared/chat/subagent-activity.js'
import type { SubagentsAgent, SubagentsColor, SubagentsTask, TagVariant } from 'pxd'
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import ITablerX from '~icons/tabler/x'
import { sessionById } from '../../composables/chat/state.js'
import { provideMarkdownContainer } from '../../contexts/markdown.js'
import { electronApi } from '../../ipc/electron-api.js'
import ChatMarkdown from '../chat/ChatMarkdown.vue'

const props = defineProps<{
  sessionId: string
  emptyText: string
}>()

const { t } = useI18n()

const summaryChars = 24
const tailMs = 1000
const refreshDelayMs = 150

const timeline = shallowRef<SubagentTimeline>({ lanes: [], activities: [] })
const selectedId = shallowRef<string | null>(null)

provideMarkdownContainer(computed(() => sessionById.value.get(props.sessionId)?.containerId))

let loadGen = 0
let refreshTimer: ReturnType<typeof setTimeout> | undefined

const load = async () => {
  const id = props.sessionId
  const gen = (loadGen += 1)

  try {
    const next = await electronApi?.chat.subagentTimeline(id)

    if (next && props.sessionId === id && gen === loadGen) {
      timeline.value = next
    }
  } catch {
    // Keep the current snapshot on a transient read failure
  }
}

const scheduleLoad = () => {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined
    void load()
  }, refreshDelayMs)
}

watch(
  () => props.sessionId,
  () => {
    loadGen += 1
    selectedId.value = null
    timeline.value = { lanes: [], activities: [] }
    void load()
  },
  { immediate: true },
)

const stopListening = electronApi?.chat.onEvent((event) => {
  const id = props.sessionId

  if (event.type === 'shared-board' && event.sessionId === id) {
    void load()
    return
  }

  if (event.type === 'subagents' && event.parentSessionId === id) {
    void load()
    return
  }

  if (event.type === 'run' && event.sessionId === id) {
    scheduleLoad()
  }
})

onUnmounted(() => {
  clearTimeout(refreshTimer)
  stopListening?.()
})

const memberColors: readonly SubagentsColor[] = ['teal', 'purple', 'amber', 'pink', 'green']

const kindStyle: Record<SubagentActivityKind, { color?: SubagentsColor; badge: TagVariant }> = {
  turn: { badge: 'blue-subtle' },
  task: { badge: 'teal-subtle' },
  dispatch: { badge: 'blue-subtle' },
  update: { badge: 'teal-subtle' },
  result: { badge: 'green-subtle' },
  error: { color: 'red', badge: 'red-subtle' },
  aborted: { badge: 'gray-subtle' },
  note: { badge: 'gray-subtle' },
}

const agents = computed<SubagentsAgent[]>(() => {
  let memberIndex = 0

  return timeline.value.lanes.map((lane) => ({
    id: lane.id,
    label: lane.label,
    role: lane.role,
    color:
      lane.role === 'orchestrator'
        ? 'blue'
        : lane.role === 'user'
          ? 'gray'
          : memberColors[memberIndex++ % memberColors.length]!,
  }))
})

const sortedActivities = computed(() =>
  [...timeline.value.activities].sort(
    (left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt),
  ),
)

const kindLabel = (kind: SubagentActivityKind) => t(`rightPanel.timeline.kind.${kind}`)

const summaryOf = (text: string) => {
  const body = text.replace(/\s+/g, ' ').trim()

  return body.length > summaryChars ? `${body.slice(0, summaryChars)}…` : body
}

const labelOf = (activity: SubagentActivity) => {
  const prefix = activity.seq === undefined ? '' : `#${activity.seq} `
  const kind = kindLabel(activity.kind)
  const text = activity.title?.trim() || summaryOf(activity.text)

  return text ? `${prefix}${kind} · ${text}` : `${prefix}${kind}`
}

const taskStatusOf = (activity: SubagentActivity): SubagentsTask['status'] => {
  switch (activity.status) {
    case 'completed':
      return 'completed'
    case 'error':
    case 'interrupted':
      return 'error'
    case 'pending':
      return 'pending'
    case 'running':
    case 'waiting':
      return 'running'
    default:
      return undefined
  }
}

const tasks = computed<SubagentsTask[]>(() => {
  const list = sortedActivities.value

  if (!list.length) {
    return []
  }

  const origin = Date.parse(list[0]!.startedAt)
  const now = Date.now()

  return list.map((activity) => {
    const start = Math.max(0, Date.parse(activity.startedAt) - origin)
    // A point activity has no end of its own: give it a fixed stub instead of stretching it to the next one.
    const end = activity.endedAt
      ? Math.max(start, Date.parse(activity.endedAt) - origin)
      : activity.open
        ? Math.max(start, now - origin)
        : start + tailMs
    const style = kindStyle[activity.kind]
    const color = activity.status === 'error' ? 'red' : style.color
    const status = taskStatusOf(activity)

    return {
      id: activity.id,
      agent: activity.laneId,
      label: labelOf(activity),
      start,
      end,
      ...(color ? { color } : {}),
      ...(activity.from ? { from: activity.from } : {}),
      ...(status ? { status } : {}),
    }
  })
})

const selectTask = (value: string | number | null) => {
  selectedId.value = typeof value === 'string' ? value : null
}

const selectedActivity = computed(() =>
  timeline.value.activities.find((activity) => activity.id === selectedId.value),
)

const laneLabels = computed(
  () => new Map(timeline.value.lanes.map((lane) => [lane.id, lane.label] as const)),
)

const authorLabel = computed(() => {
  const activity = selectedActivity.value

  if (!activity) {
    return ''
  }

  const laneId = activity.authorLaneId ?? activity.laneId

  return laneLabels.value.get(laneId) ?? laneId
})

const targetLabels = computed(() =>
  (selectedActivity.value?.targetLaneIds ?? []).map((id) => laneLabels.value.get(id) ?? id),
)

const incrementalResult = computed(() => {
  const activity = selectedActivity.value

  return activity?.kind === 'result' && activity.files !== undefined && activity.text === ''
    ? activity
    : null
})

const hasSourceReply = computed(() => {
  const from = selectedActivity.value?.from

  return from !== undefined && timeline.value.activities.some((activity) => activity.id === from)
})

const selectSourceReply = () => {
  const from = selectedActivity.value?.from

  if (from !== undefined) {
    selectedId.value = from
  }
}

const badgeVariant = (activity: SubagentActivity): TagVariant =>
  activity.status === 'error' ? 'red-subtle' : kindStyle[activity.kind].badge
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto p-2 flex flex-col gap-2 scrollbar-gutter-stable">
    <PSubagents
      :agents="agents"
      :data="tasks"
      :model-value="selectedId"
      mode="overview"
      :empty-text="emptyText"
      @update:model-value="selectTask"
    />

    <div
      v-if="selectedActivity"
      class="flex flex-col gap-2 rounded-lg border bg-background-100 p-3"
    >
      <div class="flex items-start gap-2">
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs">
          <span class="font-medium">{{ authorLabel }}</span>
          <template v-if="targetLabels.length">
            <span class="text-foreground-secondary">→</span>
            <span class="min-w-0 truncate text-foreground-secondary">
              {{ targetLabels.join(', ') }}
            </span>
          </template>
          <span v-else-if="selectedActivity.broadcast" class="text-foreground-secondary">
            {{ t('rightPanel.timeline.broadcast') }}
          </span>
          <PTag :variant="badgeVariant(selectedActivity)">
            {{ kindLabel(selectedActivity.kind) }}
          </PTag>
          <span v-if="selectedActivity.seq !== undefined" class="text-foreground-secondary">
            #{{ selectedActivity.seq }}
          </span>
        </div>
        <button
          type="button"
          class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none self-focus-ring"
          :aria-label="t('rightPanel.timeline.close')"
          :title="t('rightPanel.timeline.close')"
          @click="selectedId = null"
        >
          <ITablerX class="size-3" />
        </button>
      </div>
      <div v-if="incrementalResult" class="flex flex-col gap-1.5 text-xs">
        <span class="font-medium text-foreground">{{
          t('rightPanel.timeline.resultCompleted')
        }}</span>
        <template v-if="incrementalResult.files?.length">
          <span class="text-foreground-secondary">{{ t('rightPanel.timeline.resultFiles') }}</span>
          <ul class="flex flex-col gap-0.5 font-mono break-all">
            <li v-for="file in incrementalResult.files" :key="file">{{ file }}</li>
          </ul>
        </template>
        <span v-else class="text-foreground-secondary">
          {{ t('rightPanel.timeline.resultNoFiles') }}
        </span>
        <button
          v-if="hasSourceReply"
          type="button"
          class="w-fit cursor-pointer rounded-sm text-start text-foreground-secondary underline decoration-dotted outline-none self-focus-ring hover:text-foreground"
          @click="selectSourceReply"
        >
          {{ t('rightPanel.timeline.viewTaskReply') }}
        </button>
      </div>
      <ChatMarkdown v-else :value="selectedActivity.text" compact />
    </div>
  </div>
</template>
