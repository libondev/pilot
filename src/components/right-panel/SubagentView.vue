<script setup lang="ts">
import type { ChatApprovalDecision, ChatMessage, ChatPart } from '../../../shared/chat/chat.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, shallowRef, watch, watchEffect } from 'vue'
import { sendApproval } from '../../composables/chat/approvals.js'
import { useSubagentSession } from '../../composables/chat/use-subagent-session.js'
import { provideChatTranscript } from '../../contexts/chat-transcript.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import ChatPromptBubble from '../chat/ChatPromptBubble.vue'
import ChatReplyBubble from '../chat/ChatReplyBubble.vue'

const props = defineProps<{ sessionId: string; parentSessionId: string }>()

const emit = defineEmits<{
  canContinue: [value: boolean]
}>()

const { panel } = usePanesContext()

const sessionId = computed(() => props.sessionId)
const { state, loading, failure, session, streaming, approval, canContinue } = useSubagentSession(
  () => props.sessionId,
)

provideChatTranscript({
  containerId: computed(() => session.value?.containerId),
  approval,
  answerApproval: async (requestId, decision: ChatApprovalDecision, remember) => {
    await sendApproval(requestId, decision, remember, (cause) => {
      useMessage(errorText(cause), { variant: 'error' })
    })
  },
  openSubagent: (childId, title) => {
    panel.open({ kind: 'subagents', sessionId: props.parentSessionId, childId, title })
  },
})

const scrollRef = shallowRef<{ scrollTo: (top: number, left: number) => void }>()

watch(sessionId, () => {
  scrollRef.value?.scrollTo(0, 0)
})

watchEffect(() => {
  emit('canContinue', canContinue.value)
})

const displayParts = (message: ChatMessage): ChatPart[] => {
  if (message.parts?.length) {
    return message.parts
  }

  return message.content ? [{ id: `${message.id}:text`, type: 'text', text: message.content }] : []
}
</script>

<template>
  <div class="relative flex flex-col h-full min-h-0">
    <PAlert v-if="failure" variant="error" class="m-2" :text="failure" />

    <PScrollArea
      v-else
      ref="scrollRef"
      class="flex-1 min-h-0"
      content-class="px-3 mx-auto max-w-4xl!"
      fader-direction="vertical"
    >
      <template v-if="session">
        <template v-for="message in session.messages" :key="message.id">
          <ChatPromptBubble
            v-if="message.role === 'user'"
            :text="message.content"
            :display="message.display"
            :message-id="message.id"
            :data-message-id="message.id"
          />

          <ChatReplyBubble
            v-else
            :message-id="message.id"
            :data-message-id="message.id"
            :parts="displayParts(message)"
            :stopped="message.stopped"
            :error="message.error"
            :interrupted="message.interrupted"
          />
        </template>

        <ChatReplyBubble
          v-if="streaming && state?.parts.length"
          :message-id="state.replyId ?? '__streaming__'"
          :parts="state.parts"
          streaming
        />

        <PAlert v-if="state?.error" variant="error" :text="state.error" />
      </template>
    </PScrollArea>

    <div v-if="loading && !session" class="absolute inset-0 flex items-center justify-center">
      <PSpinner />
    </div>
  </div>
</template>
