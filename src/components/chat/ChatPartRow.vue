<script setup lang="ts">
import type { ChatApprovalDecision, ChatPart, ChatToolPart } from '../../../shared/chat/chat.js'
import PCodeBlock from 'pxd/components/code-block'
import { computed, ref } from 'vue'
import { sourcesOf } from '../../../shared/chat/tool-sources.js'
import { openImageViewer } from '../../composables/chat/image-viewer.js'
import { previewItemsOf } from '../../composables/chat/images.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import ChatMarkdown from './ChatMarkdown.vue'
import ChatOutputImage from './ChatOutputImage.vue'
import ChatSources from './ChatSources.vue'
import ChatStoredImage from './ChatStoredImage.vue'
import { heldForApproval, toolStatus } from './part-rules.js'

const props = defineProps<{
  part: ChatPart
  messageId: string
  streaming?: boolean
  /** The part is the one the run is still writing, so its header reads as in progress. */
  live?: boolean
  /** Position of an output image among the reply's pictures, counting from 1. */
  ordinal?: number
}>()

type ToolPart = ChatToolPart
type NoticePart = Extract<ChatPart, { type: 'notice' }>

const { t } = useI18n()

const chat = useChatSessionContext()

/** A stored part carries its cards; one saved before they existed is read from the output it kept. */
const sourcesFor = (part: ToolPart) => part.sources ?? sourcesOf(part.name, part.output)

/** Pictures this call returned, empty for anything that is not a call. */
const images = computed(() => (props.part.type === 'tool' ? (props.part.images ?? []) : []))

// A call's pictures open as one set, so the arrows walk through what that call returned
const openImage = (index: number) =>
  void openImageViewer(previewItemsOf(props.messageId, images.value), index)

const thinkingTitle = computed(() => (props.live ? t('chat.thinking') : t('chat.thought')))

/** The ask the run is holding; the card renders in the tool part it names. */
const approval = computed(() => chat.approval.value)

/** This row is the card, not the call: the answer arrives before the call has an output. */
const pendingApproval = computed(() => heldForApproval(props.part, approval.value, props.streaming))

/** The slot replaces the block pxd used to render, and that block pretty-printed JSON. */
const codeOf = (output: string) => {
  try {
    return { text: JSON.stringify(JSON.parse(output), null, 2), language: 'json' }
  } catch {
    return { text: output, language: undefined }
  }
}

/** A notice either names a key or carries the sentence a hook wrote. */
const noticeText = (part: NoticePart) => {
  if (part.code !== 'hookMessage') {
    return t(`chat.notice.${part.code}`, { count: part.count })
  }

  return part.translation ? t(part.translation.key, part.translation.params ?? {}) : part.message
}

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
  <PReasoning
    v-if="part.type === 'thinking'"
    variant="simple"
    shimmer-variant="tonic"
    :title="thinkingTitle"
    :expand="false"
    :streaming="live"
  >
    <ChatMarkdown :value="part.text" :streaming="live" compact />
  </PReasoning>

  <PApprovalCard
    v-else-if="pendingApproval"
    :aria-label="t('chat.approval.title')"
    :title="t('chat.approval.title')"
    :description="t(`chat.approval.reasons.${approval!.reason}`)"
    :command="approval!.command"
    :variant="approval!.reason === 'dangerous' ? 'error' : 'warning'"
    :loading="answering"
    :rememberable="approval!.rememberable"
    :remember-label="t('chat.approval.always')"
    :data-agent-confirm="t('chat.approval.confirm')"
    @decide="onDecide"
  />

  <div v-else-if="part.type === 'tool'" class="flex flex-col items-start gap-1">
    <PToolCall
      variant="simple"
      :title="part.name"
      :status="toolStatus(part, streaming)"
      :input="part.input"
      :output="part.output"
      :expand="false"
    >
      <template v-if="images.length" #output>
        <PCodeBlock
          v-if="part.output"
          :content="codeOf(part.output).text"
          :language="codeOf(part.output).language"
          copy-btn="hidden"
        />

        <div class="flex flex-wrap gap-2">
          <ChatStoredImage
            v-for="(image, at) in images"
            :key="image.id"
            :message-id="messageId"
            :image="image"
            :alt="t('chat.imageAlt', { index: at + 1 })"
            variant="thumb"
            class="size-20"
            :open-with="() => openImage(at)"
          />
        </div>
      </template>
    </PToolCall>

    <ChatSources v-if="sourcesFor(part)?.length" :sources="sourcesFor(part) ?? []" />
  </div>

  <div v-else-if="part.type === 'output-image'" class="max-w-md">
    <ChatOutputImage :message-id="messageId" :image="part" :index="ordinal ?? 1" />
  </div>

  <p v-else-if="part.type === 'notice'" class="text-sm text-foreground-secondary">
    {{ noticeText(part) }}
  </p>

  <ChatMarkdown
    v-else-if="part.type === 'text'"
    :value="part.displayText ?? part.text"
    :streaming="live"
  />
</template>
