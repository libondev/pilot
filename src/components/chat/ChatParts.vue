<script setup lang="ts">
import type { ChatPart } from '../../../shared/chat/chat.js'
import { isNil } from 'pxd/utils/is'
import { computed } from 'vue'
import ChatMarkdown from './ChatMarkdown.vue'

const props = defineProps<{
  parts?: readonly ChatPart[]
  /** Plain text of a message stored before parts existed, or of a run that has produced none yet. */
  content: string
  streaming?: boolean
}>()

type ToolPart = Extract<ChatPart, { type: 'tool' }>
type ThinkingPart = Extract<ChatPart, { type: 'thinking' }>

const { t } = useI18n()

const shown = computed<readonly ChatPart[]>(() =>
  props.parts?.length ? props.parts : [{ id: 'content', type: 'text', text: props.content }],
)

// One decimal, so a fast step does not read as "0s"
const durationText = (ms?: number) => {
  if (isNil(ms)) {
    return
  }

  return t('chat.duration', { seconds: (ms / 1000).toFixed(1) })
}

// PToolCall shows nothing but the name in its header, so the duration rides along in that string
const nameOf = (part: ToolPart) =>
  part.durationMs === undefined ? part.name : `${part.name} · ${durationText(part.durationMs)}`

// Only the trailing part can still be growing, and only while the run is in flight
const liveId = computed(() => (props.streaming ? (shown.value.at(-1)?.id ?? '') : ''))

// The header is title-only, so the part's state is spelled out there: in flight, done with a
// known duration, and done without one (parts persisted before durations were recorded).
const titleOf = (part: ThinkingPart) => {
  if (part.id === liveId.value) {
    return t('chat.thinking')
  }

  return isNil(part.durationMs)
    ? t('chat.thought')
    : t('chat.thoughtFor', { duration: durationText(part.durationMs) })
}

// The call is emitted before it runs, so a part without output is the one in flight
const statusOf = (part: ToolPart) => {
  if (part.output === undefined) {
    return 'running'
  }

  return part.isError ? 'error' : 'completed'
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <template v-for="part in shown" :key="part.id">
      <PReasoning
        v-if="part.type === 'thinking'"
        variant="simple"
        :title="titleOf(part)"
        :streaming="part.id === liveId"
      >
        <div class="whitespace-pre-wrap">{{ part.text }}</div>
      </PReasoning>

      <PToolCall
        v-else-if="part.type === 'tool'"
        :expand="part.id === liveId"
        variant="simple"
        :name="nameOf(part)"
        :status="statusOf(part)"
        :input="part.input"
        :output="part.output"
      />

      <ChatMarkdown v-else :value="part.text" :streaming="part.id === liveId" />
    </template>
  </div>
</template>
