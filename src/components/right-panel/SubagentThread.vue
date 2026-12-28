<script setup lang="ts">
import type {
  ChatAgentRef,
  ChatMessage,
  ChatQueuedPrompt,
  ChatSessionRef,
} from '../../../shared/chat/chat.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, watch } from 'vue'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import ITablerX from '~icons/tabler/x'
import {
  agentRefsOf,
  imagesOf,
  isIncompleteReply,
  isWakeupMessage,
  promptTextOf,
  sessionRefsOf,
} from '../../../shared/chat/chat.js'
import { provideChatSession } from '../../contexts/chat-session.js'
import { provideChatTranscript } from '../../contexts/chat-transcript.js'
import { errorText } from '../../i18n/errors.js'
import ChatComposer from '../chat/ChatComposer.vue'
import ChatPromptBubble from '../chat/ChatPromptBubble.vue'
import ChatPromptMessage from '../chat/ChatPromptMessage.vue'
import ChatReplyBubble from '../chat/ChatReplyBubble.vue'
import ChatRunPanels from '../chat/ChatRunPanels.vue'
import ChatWakeupRow from '../chat/ChatWakeupRow.vue'
import { splitReplySegments } from '../chat/part-rules.js'

/** One subagent's conversation: the main chat's transcript and composer on a secondary session. */

const props = defineProps<{ sessionId: string }>()

const { t } = useI18n()

const chat = provideChatSession({ primary: false })
const {
  chat: activeChat,
  streaming,
  parts: liveParts,
  replyId,
  loading,
  loadingEarlier,
  error,
  queue,
} = chat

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

type StreamingItem = { id: string; kind: 'streaming' }
type EarlierItem = { id: string; kind: 'earlier' }
type SteerItem = { id: string; kind: 'steer'; prompt: ChatQueuedPrompt }
type ThreadItem = ChatMessage | StreamingItem | EarlierItem | SteerItem

const isKind = <K extends string>(
  item: ThreadItem,
  kind: K,
): item is Extract<ThreadItem, { kind: K }> => 'kind' in item && item.kind === kind

const messages = computed(() => activeChat.value?.session.messages ?? [])

// A steered prompt waits at the end until the run absorbs it into the reply, where the prompt part
// keeps the queue item's id
const absorbedIds = computed(() => {
  const ids = new Set<string>()
  const last = messages.value.at(-1)

  for (const part of [
    ...(last?.role === 'assistant' ? (last.parts ?? []) : []),
    ...liveParts.value,
  ]) {
    if (part.type === 'prompt') {
      ids.add(part.id)
    }
  }

  return ids
})

const items = computed<(ThreadItem & { viewKey: string })[]>(() => {
  const list: ThreadItem[] = []

  if (activeChat.value?.session.history.hasEarlier === true) {
    list.push({ id: '__loadEarlier__', kind: 'earlier' })
  }

  // The finished reply can land one event before `streaming` clears; hide it until then
  const live = streaming.value && replyId.value ? replyId.value : undefined

  for (const message of messages.value) {
    if (message.id !== live) {
      list.push(message)
    }
  }

  if (live) {
    list.push({ id: live, kind: 'streaming' })
  }

  for (const prompt of queue.value) {
    if (prompt.mode === 'steer' && !absorbedIds.value.has(prompt.id)) {
      list.push({ id: `pending-steer:${prompt.id}`, kind: 'steer', prompt })
    }
  }

  return list.map((item) => ({ ...item, viewKey: 'kind' in item ? item.id : chat.rowKeyOf(item) }))
})

const lastMessage = computed(() => messages.value.at(-1))

// Only the newest reply can be resumed, and only once the run is not holding it
const continuableId = computed(() => {
  const last = lastMessage.value

  return !streaming.value && last?.role === 'assistant' && isIncompleteReply(last)
    ? last.id
    : undefined
})

const segmentsOf = (item: ThreadItem) => {
  if ('kind' in item) {
    return item.kind === 'streaming' ? splitReplySegments(liveParts.value) : []
  }

  if (item.role !== 'assistant') {
    return []
  }

  // A message stored before parts existed still shows its text
  const stored = item.parts?.length
    ? item.parts
    : item.content
      ? [{ id: `${item.id}:text`, type: 'text' as const, text: item.content }]
      : []

  return splitReplySegments(stored)
}

const waitingText = computed(() => {
  const retrying = activeChat.value?.retrying

  return retrying
    ? t('chat.retrying', { attempt: retrying.attempt, attempts: retrying.attempts })
    : t('chat.waiting')
})

const steerText = (prompt: ChatQueuedPrompt) => {
  if (prompt.display) {
    return prompt.display
  }

  if (prompt.text) {
    return prompt.text
  }

  return prompt.imageCount ? t('chat.imageCount', { count: prompt.imageCount }) : ''
}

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
      :data="items"
    >
      <template #item="{ item }">
        <div v-if="isKind(item, 'earlier')" class="flex justify-center py-2">
          <PButton variant="ghost" :loading="loadingEarlier" @click="chat.loadEarlier()">
            {{ t('chat.loadEarlier') }}
          </PButton>
        </div>

        <PBubble
          v-else-if="isKind(item, 'steer')"
          role="user"
          variant="default"
          class="pbe-1.5"
          data-pending-steer
        >
          <ChatPromptMessage
            v-if="steerText(item.prompt)"
            :text="steerText(item.prompt)"
            message-id=""
          />

          <template #footer>
            <PButton
              icon-only
              size="xxs"
              variant="ghost"
              :title="t('chat.queueEdit')"
              @click="chat.editQueued(item.prompt.id)"
            >
              <ITablerPencil />
            </PButton>
            <PButton
              icon-only
              size="xxs"
              variant="ghost"
              :title="t('chat.queueRemove')"
              @click="chat.removeQueued(item.prompt.id)"
            >
              <ITablerX />
            </PButton>
          </template>
        </PBubble>

        <template v-else-if="'kind' in item || item.role === 'assistant'">
          <template v-for="segment in segmentsOf(item)" :key="segment.key">
            <ChatPromptBubble
              v-if="segment.kind === 'prompt'"
              :text="segment.part.text"
              :display="segment.part.display"
              :images="segment.part.images"
              :session-refs="segment.part.sessionRefs"
              :agent-refs="segment.part.agentRefs"
              :message-id="item.id"
            />

            <ChatReplyBubble
              v-else
              :message-id="item.id"
              :data-message-id="segment.last ? item.id : undefined"
              :parts="segment.parts"
              :streaming="isKind(item, 'streaming')"
              :waiting="isKind(item, 'streaming') && segment.last ? waitingText : undefined"
              :stopped="!('kind' in item) && item.stopped"
              :error="'kind' in item ? undefined : item.error"
              :interrupted="!('kind' in item) && item.interrupted"
            >
              <template v-if="segment.last && item.id === continuableId" #footer>
                <PButton size="xxs" variant="ghost" @click="chat.continueReply()">
                  <template #prefix>
                    <ITablerPlayerPlay />
                  </template>
                  {{ t('rightPanel.subagent.continue') }}
                </PButton>
              </template>
            </ChatReplyBubble>
          </template>
        </template>

        <ChatWakeupRow
          v-else-if="isWakeupMessage(item)"
          :message-id="item.id"
          :text="promptTextOf(item)"
        />

        <ChatPromptBubble
          v-else
          :data-message-id="item.id"
          :message-id="item.id"
          :text="promptTextOf(item)"
          :images="imagesOf(item)"
          :session-refs="sessionRefsOf(item)"
          :agent-refs="agentRefsOf(item)"
        />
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
