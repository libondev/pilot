<script setup lang="ts">
import type { ChatAgentRef, ChatSessionRef } from '../../../shared/chat/chat.js'
import type { BubbleGroup } from 'pxd'
import { useMessage } from 'pxd/composables/use-message'
import { computed, shallowRef, watch } from 'vue'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import { isIncompleteReply } from '../../../shared/chat/chat.js'
import { useHistoryMessages } from '../../composables/chat/use-history-messages.js'
import { provideChatSession } from '../../contexts/chat-session.js'
import { provideChatTranscript } from '../../contexts/chat-transcript.js'
import { errorText } from '../../i18n/errors.js'
import ChatComposer from '../chat/ChatComposer.vue'
import ChatFileChanges from '../chat/ChatFileChanges.vue'
import ChatHistoryMessage from '../chat/ChatHistoryMessage.vue'
import ChatLiveTail from '../chat/ChatLiveTail.vue'
import ChatOverlayLayout from '../chat/ChatOverlayLayout.vue'
import ChatRunPanels from '../chat/ChatRunPanels.vue'
import { changesFor, changesSeqOf } from '../chat/message-capabilities.js'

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

const bubbleGroupRef = shallowRef<InstanceType<typeof BubbleGroup>>()

const onInitialComposerSync = () => {
  bubbleGroupRef.value?.forceStickToBottom()
}

const hasEarlier = computed(() => activeChat.value?.session.history.hasEarlier === true)

const historyMessages = useHistoryMessages({
  messages: () => activeChat.value?.session.messages ?? [],
  streaming: () => streaming.value,
  replyId: () => replyId.value,
  rowKeyOf: chat.rowKeyOf,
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
  <ChatOverlayLayout @initial-sync="onInitialComposerSync">
    <PBubbleGroup
      :key="sessionId"
      ref="bubbleGroupRef"
      class="min-h-0 flex-1 h-full scrollbar-gutter-stable"
      data-key="viewKey"
      :data="historyMessages"
    >
      <template #header>
        <div v-if="hasEarlier" class="flex justify-center py-2 [overflow-anchor:none]">
          <PButton variant="ghost" :loading="loadingEarlier" @click="chat.loadEarlier()">
            {{ t('chat.loadEarlier') }}
          </PButton>
        </div>
      </template>

      <template #item="{ item }">
        <ChatHistoryMessage :message="item">
          <template v-if="item.role === 'assistant' && changesFor(item).length" #reply-after>
            <ChatFileChanges class="mbs-1" :files="changesFor(item)" :seq="changesSeqOf(item)" />
          </template>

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

    <template #composer>
      <ChatRunPanels />

      <ChatComposer variant="subagent" @send="send" />
    </template>

    <template #overlay>
      <div
        v-if="loading && !activeChat"
        class="absolute inset-0 flex items-center justify-center"
        style="padding-block-end: var(--composer-clearance)"
      >
        <PSpinner />
      </div>
    </template>
  </ChatOverlayLayout>
</template>
