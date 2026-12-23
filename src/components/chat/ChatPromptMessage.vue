<script setup lang="ts">
import type { ChatPromptPart } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import ChatImageChips from './ChatImageChips.vue'
import ChatPromptText from './ChatPromptText.vue'
import ChatSessionChips from './ChatSessionChips.vue'

const props = defineProps<{
  text: string
  display?: string
  images?: ChatPromptPart['images']
  sessionRefs?: ChatPromptPart['sessionRefs']
  messageId: string
}>()

const shown = computed(() => props.display || props.text)
</script>

<template>
  <div v-if="shown || images?.length || sessionRefs?.length" class="flex min-w-0 flex-col">
    <ChatPromptText v-if="shown" :text="shown" />
    <ChatImageChips v-if="images?.length" :message-id="messageId" :parts="images" />
    <ChatSessionChips v-if="sessionRefs?.length" :parts="sessionRefs" />
  </div>
</template>
