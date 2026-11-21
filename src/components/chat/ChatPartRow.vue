<script setup lang="ts">
import type { ChatApprovalDecision, ChatPart, ChatToolPart } from '../../../shared/chat/chat.js'
import PCodeBlock from 'pxd/components/code-block'
import { computed, ref } from 'vue'
import { sourcesOf } from '../../../shared/chat/tool-sources.js'
import { codemodeName } from '../../../shared/tools/codemode.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import ChatCodemodeCall from './ChatCodemodeCall.vue'
import ChatMarkdown from './ChatMarkdown.vue'
import ChatOutputImage from './ChatOutputImage.vue'
import ChatSources from './ChatSources.vue'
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

const thinkingTitle = computed(() => (props.live ? t('chat.thinking') : t('chat.thought')))

/** The ask the run is holding; the card renders in the tool part it names. */
const approval = computed(() => chat.approval.value)

/** This row is the card, not the call: the answer arrives before the call has an output. */
const pendingApproval = computed(() => heldForApproval(props.part, approval.value, props.streaming))

/** A call a script asked for says so, even though the card sits on the script's row. */
const approvalTitle = computed(() =>
  approval.value?.via
    ? t('chat.approval.nestedTitle', { tool: approval.value.tool })
    : t('chat.approval.title'),
)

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
    :aria-label="approvalTitle"
    :title="approvalTitle"
    :description="t(`chat.approval.reasons.${approval!.reason}`)"
    :command="approval!.command"
    :variant="approval!.reason === 'dangerous' ? 'error' : 'warning'"
    :loading="answering"
    :rememberable="approval!.rememberable"
    :remember-label="t('chat.approval.always')"
    :data-agent-confirm="t('chat.approval.confirm')"
    @decide="onDecide"
  />

  <template v-else-if="part.type === 'tool'">
    <ChatCodemodeCall v-if="part.name === codemodeName" :part="part" :streaming="streaming" />

    <PToolCall
      v-else
      variant="simple"
      :title="part.name"
      :status="toolStatus(part, streaming)"
      :input="part.input"
      :output="part.output"
      :expand="false"
    >
      <!-- Pictures are an answer, not a detail: the reply draws them outside the fold -->
      <template v-if="part.output" #output>
        <PCodeBlock
          :content="codeOf(part.output).text"
          :language="codeOf(part.output).language"
          copy-btn="hidden"
        />
      </template>
    </PToolCall>

    <ChatSources v-if="sourcesFor(part)?.length" :sources="sourcesFor(part) ?? []" />
  </template>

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
