<script setup lang="ts">
import type { ChatMessage, ChatSubagentSummary } from '../../../shared/chat/chat.js'
import {
  agentRefsOf,
  imagesOf,
  isWakeupMessage,
  promptTextOf,
  sessionRefsOf,
} from '../../../shared/chat/chat.js'
import ChatPromptBubble from './ChatPromptBubble.vue'
import ChatReplySegments from './ChatReplySegments.vue'
import ChatWakeupRow from './ChatWakeupRow.vue'

defineProps<{
  message: ChatMessage
  subagents?: readonly ChatSubagentSummary[]
}>()
</script>

<template>
  <ChatReplySegments
    v-if="message.role === 'assistant'"
    :message-id="message.id"
    :parts="message.parts"
    :fallback-content="message.content"
    :stopped="message.stopped"
    :error="message.error"
    :interrupted="message.interrupted"
    :subagents="subagents"
  >
    <template v-if="$slots['reply-after']" #after>
      <slot name="reply-after" />
    </template>

    <template v-if="$slots['reply-footer']" #footer>
      <slot name="reply-footer" />
    </template>
  </ChatReplySegments>

  <ChatWakeupRow
    v-else-if="isWakeupMessage(message)"
    :message-id="message.id"
    :text="promptTextOf(message)"
  />

  <ChatPromptBubble
    v-else
    :data-message-id="message.id"
    :message-id="message.id"
    :text="promptTextOf(message)"
    :images="imagesOf(message)"
    :session-refs="sessionRefsOf(message)"
    :agent-refs="agentRefsOf(message)"
    :subagents="subagents"
  >
    <template v-if="$slots['prompt-footer']" #footer>
      <slot name="prompt-footer" />
    </template>
  </ChatPromptBubble>
</template>
