<script setup lang="ts">
import type {
  ChatApprovalDecision,
  ChatPartRef,
  ChatToolPartRef,
} from '../../../shared/chat/chat.js'
import PCodeBlock from 'pxd/components/code-block'
import PImagePreview from 'pxd/components/image-preview'
import { isNil } from 'pxd/utils/is'
import { computed, ref } from 'vue'
import { isRecord } from '../../../shared/core/guards.js'
import { previewItemsOf } from '../../composables/chat/images.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'
import ChatMarkdown from './ChatMarkdown.vue'

const props = defineProps<{
  parts?: readonly ChatPartRef[]
  messageId: string
  streaming?: boolean
}>()

type ToolPart = ChatToolPartRef
type ThinkingPart = Extract<ChatPartRef, { type: 'thinking' }>

const { t } = useI18n()

const chat = useChatSessionContext()
const { panel } = usePanesContext()

const shown = computed<readonly ChatPartRef[]>(
  () =>
    props.parts?.filter(
      (part) => part.type !== 'context' && part.type !== 'tools' && part.type !== 'suggestions',
    ) ?? [],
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

/** The slot replaces the block pxd used to render, and that block pretty-printed JSON. */
const codeOf = (output: string) => {
  try {
    return { text: JSON.stringify(JSON.parse(output), null, 2), language: 'json' }
  } catch {
    return { text: output, language: undefined }
  }
}

/** The patch alone does not say which file it belongs to; the call's own arguments do. */
const pathOf = (part: ToolPart) => {
  try {
    const args: unknown = JSON.parse(part.input)

    return isRecord(args) && typeof args.path === 'string' ? args.path : undefined
  } catch {
    return undefined
  }
}

const openDiff = (part: ToolPart) => {
  const path = pathOf(part)

  if (path && part.patch) {
    panel.open({ kind: 'diff', path, patch: part.patch })
  }
}

// The card replaces the call it names; once the answer lands, the part carries its output again.
const approvalFor = (part: ChatPartRef) =>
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
        shimmer-variant="tonic"
        :title="titleOf(part)"
        :expand="false"
        :streaming="part.id === liveId"
      >
        {{ part.text }}
      </PReasoning>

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

      <!-- A result with pictures opens itself: the call row alone would hide what came back -->
      <div v-else-if="part.type === 'tool'" class="flex flex-col items-start gap-1">
        <PToolCall
          variant="simple"
          :title="toolNameOf(part)"
          :status="statusOf(part)"
          :input="part.input"
          :output="part.output"
          :expand="Boolean(part.images?.length)"
        >
          <template v-if="part.images?.length" #output>
            <PCodeBlock
              v-if="part.output"
              :code="codeOf(part.output).text"
              :language="codeOf(part.output).language"
              copy-btn="hidden"
              size="sm"
            />

            <PImagePreview :data="previewItemsOf(messageId, part.images)">
              <template #error>
                <span class="text-sm text-white/70 flex size-full items-center justify-center">
                  {{ t('chat.imageUnavailable') }}
                </span>
              </template>
            </PImagePreview>
          </template>
        </PToolCall>

        <PButton
          v-if="part.patch"
          size="xs"
          variant="ghost"
          class="px-1.5"
          @click="openDiff(part)"
        >
          <template #prefix>
            <ITablerFileDiff />
          </template>
          {{ t('chat.viewDiff') }}
        </PButton>
      </div>

      <!-- A `tools` part carries declarations, not words: it has no branch, and draws nothing -->
      <ChatMarkdown
        v-else-if="part.type === 'text'"
        :value="part.text"
        :streaming="part.id === liveId"
      />
    </template>
  </div>
</template>
