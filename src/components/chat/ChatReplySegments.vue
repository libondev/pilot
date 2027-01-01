<script lang="ts">
import type { ChatPart } from '../../../shared/chat/chat.js'
import { splitReplySegments, type ReplySegment } from './part-rules.js'

const replySegmentsCache = new WeakMap<readonly ChatPart[], ReplySegment[]>()
const emptyReplySegments = splitReplySegments([])

const segmentsOfParts = (
  messageId: string,
  parts: readonly ChatPart[] | undefined,
  fallbackContent?: string,
): ReplySegment[] => {
  if (parts?.length) {
    let cached = replySegmentsCache.get(parts)

    if (!cached) {
      cached = splitReplySegments(parts)
      replySegmentsCache.set(parts, cached)
    }

    return cached
  }

  // A message stored before parts existed still shows its text
  return fallbackContent
    ? splitReplySegments([{ id: `${messageId}:text`, type: 'text', text: fallbackContent }])
    : emptyReplySegments
}
</script>

<script setup lang="ts">
import type { ChatSubagentSummary } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import ChatPromptBubble from './ChatPromptBubble.vue'
import ChatReplyBubble from './ChatReplyBubble.vue'

const props = defineProps<{
  messageId: string
  parts?: readonly ChatPart[]
  fallbackContent?: string
  streaming?: boolean
  stopped?: boolean
  error?: string
  interrupted?: boolean
  waiting?: string
  subagents?: readonly ChatSubagentSummary[]
}>()

const segments = computed(() =>
  segmentsOfParts(props.messageId, props.parts, props.fallbackContent),
)
</script>

<template>
  <template v-for="segment in segments" :key="segment.key">
    <ChatPromptBubble
      v-if="segment.kind === 'prompt'"
      :text="segment.part.text"
      :display="segment.part.display"
      :images="segment.part.images"
      :session-refs="segment.part.sessionRefs"
      :agent-refs="segment.part.agentRefs"
      :subagents="subagents"
      :message-id="messageId"
      data-prompt-part
    />

    <ChatReplyBubble
      v-else
      :message-id="messageId"
      :data-message-id="segment.last ? messageId : undefined"
      :parts="segment.parts"
      :streaming="streaming"
      :waiting="streaming && segment.last ? waiting : undefined"
      :stopped="!streaming && stopped"
      :error="streaming ? undefined : error"
      :interrupted="!streaming && interrupted"
    >
      <template v-if="segment.last && $slots.after" #after>
        <slot name="after" />
      </template>

      <template v-if="segment.last && $slots.footer" #footer>
        <slot name="footer" />
      </template>
    </ChatReplyBubble>
  </template>
</template>
