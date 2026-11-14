<script setup lang="ts">
import type {
  ChatApprovalDecision,
  ChatPart,
  ChatPicture,
  ChatToolPart,
} from '../../../shared/chat/chat.js'
import PCodeBlock from 'pxd/components/code-block'
import { isNil } from 'pxd/utils/is'
import { computed, ref } from 'vue'
import { sourcesOf } from '../../../shared/chat/tool-sources.js'
import { openImageViewer } from '../../composables/chat/image-viewer.js'
import { previewItemsOf } from '../../composables/chat/images.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import ChatMarkdown from './ChatMarkdown.vue'
import ChatOutputImage from './ChatOutputImage.vue'
import ChatSources from './ChatSources.vue'
import ChatStoredImage from './ChatStoredImage.vue'

const props = defineProps<{
  parts?: readonly ChatPart[]
  messageId: string
  streaming?: boolean
}>()

type ToolPart = ChatToolPart
type ThinkingPart = Extract<ChatPart, { type: 'thinking' }>

const { t } = useI18n()

const chat = useChatSessionContext()

const shown = computed<readonly ChatPart[]>(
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

const toolNameOf = (part: ToolPart) =>
  hasNotableDuration(part.durationMs)
    ? `${part.name} · ${durationText(part.durationMs)}`
    : part.name

/** A stored part carries its cards; one saved before they existed is read from the output it kept. */
const sourcesFor = (part: ToolPart) => part.sources ?? sourcesOf(part.name, part.output)

// Only the trailing part can still be growing, and only while the run is in flight
const liveId = computed(() => (props.streaming ? (shown.value.at(-1)?.id ?? '') : ''))

const imageOrdinal = (index: number) =>
  shown.value.slice(0, index).filter((entry) => entry.type === 'output-image').length + 1

// A call's pictures open as one set, so the arrows walk through what that call returned
const openToolImages = (images: readonly ChatPicture[], index: number) =>
  void openImageViewer(previewItemsOf(props.messageId, images), index)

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
    <template v-for="(part, index) in shown" :key="part.id">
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

            <div class="flex flex-wrap gap-2">
              <ChatStoredImage
                v-for="(image, at) in part.images"
                :key="image.id"
                :message-id="messageId"
                :image="image"
                :alt="t('chat.imageAlt', { index: at + 1 })"
                variant="thumb"
                class="size-20"
                :open-with="() => openToolImages(part.images ?? [], at)"
              />
            </div>
          </template>
        </PToolCall>

        <ChatSources v-if="sourcesFor(part)?.length" :sources="sourcesFor(part) ?? []" />
      </div>

      <div v-else-if="part.type === 'output-image'" class="max-w-md">
        <ChatOutputImage :message-id="messageId" :image="part" :index="imageOrdinal(index)" />
      </div>

      <p v-else-if="part.type === 'notice'" class="text-sm text-foreground-secondary">
        {{ t(`chat.notice.${part.code}`, { count: part.count }) }}
      </p>

      <!-- A `tools` part carries declarations, not words: it has no branch, and draws nothing -->
      <ChatMarkdown
        v-else-if="part.type === 'text'"
        :value="part.text"
        :streaming="part.id === liveId"
      />
    </template>
  </div>
</template>
