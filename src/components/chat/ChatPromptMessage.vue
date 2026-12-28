<script setup lang="ts">
import type { ChatPromptPart, ChatSubagentSummary } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import ChatAgentChips from './ChatAgentChips.vue'
import ChatImageChips from './ChatImageChips.vue'
import ChatPromptText from './ChatPromptText.vue'
import ChatSessionChips from './ChatSessionChips.vue'

const props = defineProps<{
  text: string
  display?: string
  images?: ChatPromptPart['images']
  sessionRefs?: ChatPromptPart['sessionRefs']
  agentRefs?: ChatPromptPart['agentRefs']
  subagents?: readonly ChatSubagentSummary[]
  messageId: string
}>()

const shown = computed(() => props.display || props.text)
</script>

<template>
  <div
    v-if="shown || images?.length || sessionRefs?.length || agentRefs?.length"
    class="flex min-w-0 flex-col bg-inherit"
  >
    <ChatPromptText v-if="shown" :text="shown" />
    <ChatImageChips v-if="images?.length" :message-id="messageId" :parts="images" />
    <ChatSessionChips v-if="sessionRefs?.length" :parts="sessionRefs" />
    <ChatAgentChips v-if="agentRefs?.length" :parts="agentRefs" :subagents="subagents" />
  </div>
</template>
