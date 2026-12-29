<script setup lang="ts">
import type { ChatAgentRef, ChatMessage, ChatSessionRef } from '../../../shared/chat/chat.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, watch } from 'vue'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import { isIncompleteReply } from '../../../shared/chat/chat.js'
import { provideChatSession } from '../../contexts/chat-session.js'
import { provideChatTranscript } from '../../contexts/chat-transcript.js'
import { errorText } from '../../i18n/errors.js'
import ChatComposer from '../chat/ChatComposer.vue'
import ChatHistoryMessage from '../chat/ChatHistoryMessage.vue'
import ChatLiveTail from '../chat/ChatLiveTail.vue'
import ChatRunPanels from '../chat/ChatRunPanels.vue'

/** One subagent's conversation: the main chat's transcript and composer on a secondary session. */

const props = defineProps<{ sessionId: string }>()

const { t } = useI18n()

const chat = provideChatSession({ primary: false })
const { chat: activeChat, streaming, replyId, loading, loadingEarlier, error } = chat

provideChatTranscript({
  containerId: computed(() => activeChat.value?.session.containerId),
  approval: chat.approval,
  answerApproval: chat.answerApproval,
})

watch(
  () => props.sessionId,
  (id) => void chat.open(id),
  { immediate: true },
)

watch(error, (message) => {
  if (message) {
    useMessage(errorText(message), { variant: 'error' })
  }
})

const hasEarlier = computed(() => activeChat.value?.session.history.hasEarlier === true)

// Only persisted messages live in `:data`; the streaming reply and pending steers live in `#footer`.
const historyMessages = computed<(ChatMessage & { viewKey: string })[]>(() => {
  const messages = activeChat.value?.session.messages ?? []
  const live = streaming.value && replyId.value ? replyId.value : undefined
  const filtered = live ? messages.filter((message) => message.id !== live) : messages

  return filtered.map((message) => ({ ...message, viewKey: chat.rowKeyOf(message) }))
})

// Only the newest reply can be resumed, and only once the run is not holding it
const continuableId = computed(() => {
  const last = activeChat.value?.session.messages.at(-1)

  return !streaming.value && last?.role === 'assistant' && isIncompleteReply(last)
    ? last.id
    : undefined
})

const send = (
  text: string,
  html: string,
  immediate: boolean,
  sessionRefs: ChatSessionRef[],
  agentRefs: ChatAgentRef[],
) => {
  void chat.send(text, html, { immediate, sessionRefs, agentRefs })
}
</script>

<template>
  <div class="relative flex h-full min-h-0 flex-col">
    <PBubbleGroup
      :key="sessionId"
      class="min-h-0 flex-1 scrollbar-gutter-stable"
      data-key="viewKey"
      :data="historyMessages"
    >
      <template #header>
        <div v-if="hasEarlier" class="flex justify-center py-2">
          <PButton variant="ghost" :loading="loadingEarlier" @click="chat.loadEarlier()">
            {{ t('chat.loadEarlier') }}
          </PButton>
        </div>
      </template>

      <template #item="{ item }">
        <ChatHistoryMessage :message="item">
          <template v-if="item.id === continuableId" #reply-footer>
            <PButton size="xxs" variant="ghost" @click="chat.continueReply()">
              <template #prefix>
                <ITablerPlayerPlay />
              </template>
              {{ t('rightPanel.subagent.continue') }}
            </PButton>
          </template>
        </ChatHistoryMessage>
      </template>

      <template #footer>
        <ChatLiveTail steer-variant="secondary" />
      </template>
    </PBubbleGroup>

    <div v-if="loading && !activeChat" class="absolute inset-0 flex items-center justify-center">
      <PSpinner />
    </div>

    <div class="flex shrink-0 flex-col gap-1 px-2 pbe-2">
      <ChatRunPanels />

      <ChatComposer variant="subagent" @send="send" />
    </div>
  </div>
</template>
