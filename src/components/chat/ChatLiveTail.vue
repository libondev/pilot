<script setup lang="ts">
import type { ChatQueuedPrompt, ChatSubagentSummary } from '../../../shared/chat/chat.js'
import { isNil } from 'pxd/utils/is'
import { computed, shallowRef, watch } from 'vue'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerSend from '~icons/tabler/send'
import ITablerX from '~icons/tabler/x'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import ChatPromptMessage from './ChatPromptMessage.vue'
import ChatReplySegments from './ChatReplySegments.vue'
import { queuedPromptLabel } from './part-rules.js'

const props = withDefaults(
  defineProps<{
    subagents?: readonly ChatSubagentSummary[]
    showElapsed?: boolean
    showSendNow?: boolean
    steerVariant?: 'default' | 'secondary'
  }>(),
  {
    steerVariant: 'default',
  },
)

const { t } = useI18n()
const chat = useChatSessionContext()
const { chat: activeChat, streaming, compacting, parts: liveParts, replyId, queue } = chat

const liveId = computed(() => (streaming.value && replyId.value ? replyId.value : undefined))

const waitingText = computed(() => {
  const retrying = activeChat.value?.retrying

  return retrying
    ? t('chat.retrying', { attempt: retrying.attempt, attempts: retrying.attempts })
    : t('chat.waiting')
})

const durationText = (ms: number) => {
  const total = Math.floor(ms / 1000)

  if (total < 60) {
    return t('chat.duration', { seconds: total })
  }

  const seconds = total % 60
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3600)

  return hours
    ? t('chat.durationHours', { hours, minutes, seconds })
    : t('chat.durationMinutes', { minutes, seconds })
}

const elapsedText = (times: { dd: string; hh: string; mm: string; ss: string }) => {
  const hours = Number(times.dd) * 24 + Number(times.hh)
  const minutes = Number(times.mm)
  const seconds = Number(times.ss)

  return durationText(((hours * 60 + minutes) * 60 + seconds) * 1000)
}

// Seeded once per run: a computed would read Date.now() again on every event and restart the count.
const liveStartAt = shallowRef<number>()

watch(
  [
    () => (props.showElapsed ? activeChat.value?.startedAt : undefined),
    () => (props.showElapsed ? activeChat.value?.resumeDurationMs : undefined),
  ],
  ([startedAt, resumeDurationMs]) => {
    liveStartAt.value = isNil(startedAt)
      ? undefined
      : Math.max(0, Date.now() - startedAt) + (resumeDurationMs ?? 0)
  },
  { immediate: true },
)

const finishedAt = computed(() => (props.showElapsed ? activeChat.value?.durationMs : undefined))

// A steered prompt waits at the end of the transcript until the run absorbs it into the reply, where
// the prompt part keeps the queue item's id.
const steerQueue = computed(() => queue.value.filter((prompt) => prompt.mode === 'steer'))
const emptyIds = new Set<string>()

const absorbedIds = computed(() => {
  if (!steerQueue.value.length) {
    return emptyIds
  }

  const ids = new Set<string>()
  const last = activeChat.value?.session.messages.at(-1)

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

let lastPendingSteers: ChatQueuedPrompt[] = []

const pendingSteers = computed<ChatQueuedPrompt[]>(() => {
  if (!steerQueue.value.length) {
    lastPendingSteers = []

    return lastPendingSteers
  }

  const next = steerQueue.value.filter((prompt) => !absorbedIds.value.has(prompt.id))

  if (
    next.length === lastPendingSteers.length &&
    next.every((prompt, index) => prompt === lastPendingSteers[index])
  ) {
    return lastPendingSteers
  }

  lastPendingSteers = next

  return lastPendingSteers
})

const pendingPromptText = (prompt: ChatQueuedPrompt) => queuedPromptLabel(prompt, t)
</script>

<template>
  <div v-if="liveId" class="pxd-bubble-group--item w-full">
    <ChatReplySegments
      :message-id="liveId"
      :parts="liveParts"
      :streaming="true"
      :waiting="!compacting ? waitingText : undefined"
      :subagents="subagents"
    >
      <template v-if="showElapsed" #footer>
        <PCountdown
          v-if="!isNil(liveStartAt)"
          count-up
          :enabled="isNil(finishedAt)"
          :start-at="finishedAt ?? liveStartAt"
          class="text-foreground-secondary leading-6 flex! ps-0.5 min-h-6 items-center"
        >
          <template #default="{ times }">
            {{ t('chat.streamingElapsed', { duration: elapsedText(times) }) }}
          </template>
        </PCountdown>
      </template>
    </ChatReplySegments>
  </div>

  <div
    v-for="prompt in pendingSteers"
    :key="`pending-steer:${prompt.id}`"
    class="pxd-bubble-group--item w-full"
  >
    <PBubble
      :data-message-id="`pending-steer:${prompt.id}`"
      role="user"
      :variant="steerVariant"
      class="pbe-1.5"
      data-pending-steer
    >
      <ChatPromptMessage
        v-if="pendingPromptText(prompt)"
        :text="pendingPromptText(prompt)"
        message-id=""
      />

      <template #footer>
        <PButton
          v-if="showSendNow && !streaming"
          icon-only
          size="xxs"
          variant="ghost"
          :title="t('chat.queueSendNow')"
          @click="chat.sendQueuedNow(prompt.id)"
        >
          <ITablerSend />
        </PButton>
        <PButton
          icon-only
          size="xxs"
          variant="ghost"
          :title="t('chat.queueEdit')"
          @click="chat.editQueued(prompt.id)"
        >
          <ITablerPencil />
        </PButton>
        <PButton
          icon-only
          size="xxs"
          variant="ghost"
          :title="t('chat.queueRemove')"
          @click="chat.removeQueued(prompt.id)"
        >
          <ITablerX />
        </PButton>
      </template>
    </PBubble>
  </div>
</template>
