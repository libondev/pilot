<script setup lang="ts">
import type { ChatApprovalDecision, ChatPart } from '../../../shared/chat/chat.js'
import { isNil } from 'pxd/utils/is'
import { computed, ref } from 'vue'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import ChatMarkdown from './ChatMarkdown.vue'

const props = defineProps<{
  parts?: readonly ChatPart[]
  /** Plain text of a message stored before parts existed, or of a run that has produced none yet. */
  content: string
  streaming?: boolean
}>()

type ToolPart = Extract<ChatPart, { type: 'tool' }>
type ThinkingPart = Extract<ChatPart, { type: 'thinking' }>

const { t } = useI18n()

const chat = useChatSessionContext()

const shown = computed<readonly ChatPart[]>(() =>
  props.parts?.length ? props.parts : [{ id: 'content', type: 'text', text: props.content }],
)

// A step this fast rounds to "0.1s" and says nothing, so its duration is left out of the header
const MIN_DURATION_MS = 1000

const hasNotableDuration = (ms?: number) => !isNil(ms) && ms >= MIN_DURATION_MS

// One decimal, so a fast step does not read as "0s"
const durationText = (ms?: number) => {
  if (isNil(ms)) {
    return
  }

  return t('chat.duration', { seconds: (ms / 1000).toFixed(1) })
}

// PToolCall shows nothing but the name in its header, so the duration rides along in that string
const toolNameOf = (part: ToolPart) =>
  hasNotableDuration(part.durationMs)
    ? `${part.name} · ${durationText(part.durationMs)}`
    : part.name

// Only the trailing part can still be growing, and only while the run is in flight
const liveId = computed(() => (props.streaming ? (shown.value.at(-1)?.id ?? '') : ''))

// The header is title-only, so the part's state is spelled out there: in flight, done with a
// duration worth reading, and done without one (too fast, or persisted before it was recorded).
const titleOf = (part: ThinkingPart) => {
  if (part.id === liveId.value) {
    return t('chat.thinking')
  }

  return hasNotableDuration(part.durationMs)
    ? t('chat.thoughtFor', { duration: durationText(part.durationMs) })
    : t('chat.thought')
}

const statusOf = (part: ToolPart) => {
  if (part.output === undefined) {
    return props.streaming ? 'running' : 'error'
  }

  return part.isError ? 'error' : 'completed'
}

/** The ask the run is holding; the card renders in the tool part it names. */
const approval = computed(() => chat.approval.value)

// The card replaces the call it names; once the answer lands, the part carries its output again.
const approvalFor = (part: ChatPart) =>
  props.streaming &&
  part.type === 'tool' &&
  part.output === undefined &&
  approval.value?.partId === part.id
    ? approval.value
    : undefined

// A second click is dropped here instead of racing the answer the first one is still sending
const answering = ref(false)

const answer = (decision: ChatApprovalDecision, remember: boolean) => {
  const pending = approval.value

  if (!pending || answering.value) {
    return
  }

  answering.value = true

  void chat.answerApproval(pending.requestId, decision, remember).finally(() => {
    answering.value = false
  })
}

// A dismissed card (Escape) is a refusal: the run must not be left waiting on a closed card
const onDecide = (result: { status: string; remember?: boolean }) => {
  if (result.status === 'approved') {
    answer('approved', result.remember === true)
  } else if (result.status === 'rejected' || result.status === 'dismissed') {
    answer('rejected', false)
  }
}
</script>

<template>
  <div class="flex flex-col gap-1">
    <template v-for="part in shown" :key="part.id">
      <PReasoning
        v-if="part.type === 'thinking'"
        variant="simple"
        :title="titleOf(part)"
        :expand="false"
        :streaming="part.id === liveId"
      >
        <div class="whitespace-pre-wrap">{{ part.text }}</div>
      </PReasoning>

      <div v-else-if="part.type === 'mode'" class="flex justify-center py-1">
        <span
          class="rounded-full border bg-background-100 px-2 py-0.5 text-xs text-foreground-secondary"
        >
          {{ t('chat.modeSwitched', { mode: part.label ?? part.mode }) }}
        </span>
      </div>

      <PApprovalCard
        v-else-if="approvalFor(part)"
        :title="t('chat.approval.title')"
        :description="t(`chat.approval.reasons.${approval!.reason}`)"
        :command="approval!.command"
        :variant="approval!.reason === 'dangerous' ? 'error' : 'warning'"
        :loading="answering"
        :rememberable="approval!.rememberable"
        :remember-label="t('chat.approval.always')"
        @decide="onDecide"
      />

      <PToolCall
        v-else-if="part.type === 'tool'"
        variant="simple"
        :title="toolNameOf(part)"
        :status="statusOf(part)"
        :input="part.input"
        :output="part.output"
        :expand="false"
      />

      <!-- A `tools` part carries declarations, not words: it has no branch, and draws nothing -->
      <ChatMarkdown
        v-else-if="part.type === 'text'"
        :value="part.text"
        :streaming="part.id === liveId"
      />
    </template>
  </div>
</template>
