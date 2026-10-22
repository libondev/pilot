<script setup lang="ts">
import type { ChatPart } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import ChatMarkdown from './ChatMarkdown.vue'

const props = defineProps<{
  parts?: readonly ChatPart[]
  /** Plain text of a message stored before parts existed, or of a run that has produced none yet. */
  content: string
  streaming?: boolean
}>()

type ToolPart = Extract<ChatPart, { type: 'tool' }>

const shown = computed<readonly ChatPart[]>(() =>
  props.parts?.length ? props.parts : [{ id: 'content', type: 'text', text: props.content }],
)
console.info('📦ChatParts.vue:15/(shown):\n', shown)

// Only the trailing part can still be growing, and only while the run is in flight
const liveId = computed(() => (props.streaming ? (shown.value.at(-1)?.id ?? '') : ''))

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
      <PReasoning v-if="part.type === 'thinking'" :streaming="part.id === liveId">
        <div class="whitespace-pre-wrap">{{ part.text }}</div>
      </PReasoning>

      <PToolCall
        v-else-if="part.type === 'tool'"
        :expand="part.id === liveId"
        :name="part.name"
        :status="statusOf(part)"
        :input="part.input"
        :output="part.output"
      />

      <ChatMarkdown v-else :value="part.text" :streaming="part.id === liveId" />
    </template>
  </div>
</template>
