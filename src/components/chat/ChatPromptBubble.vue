<script setup lang="ts">
import type { ChatPromptPart, ChatSubagentSummary } from '../../../shared/chat/chat.js'
import ChatPromptMessage from './ChatPromptMessage.vue'

defineProps<{
  text: string
  display?: string
  images?: ChatPromptPart['images']
  sessionRefs?: ChatPromptPart['sessionRefs']
  agentRefs?: ChatPromptPart['agentRefs']
  subagents?: readonly ChatSubagentSummary[]
  messageId: string
}>()
</script>

<template>
  <PBubble role="user" variant="secondary" class="pbe-1.5">
    <ChatPromptMessage
      :text="text"
      :display="display"
      :images="images"
      :session-refs="sessionRefs"
      :agent-refs="agentRefs"
      :subagents="subagents"
      :message-id="messageId"
    />

    <template #footer>
      <div class="min-h-6">
        <slot name="footer" />
      </div>
    </template>
  </PBubble>
</template>
