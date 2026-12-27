<script setup lang="ts">
import type { ChatPromptPart } from '../../../shared/chat/chat.js'
import ChatPromptMessage from './ChatPromptMessage.vue'

defineProps<{
  text: string
  display?: string
  images?: ChatPromptPart['images']
  sessionRefs?: ChatPromptPart['sessionRefs']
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
      :message-id="messageId"
    />

    <template v-if="$slots.footer" #footer>
      <slot name="footer" />
    </template>
  </PBubble>
</template>
