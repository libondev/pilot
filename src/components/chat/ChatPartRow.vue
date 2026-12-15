<script setup lang="ts">
import type { ChatApprovalDecision, ChatPart } from '../../../shared/chat/chat.js'
import PCodeBlock from 'pxd/components/code-block'
import { computed, shallowRef } from 'vue'
import ITablerBrain from '~icons/tabler/brain'
import { codemodeName } from '../../../shared/tools/codemode.js'
import { pictureToolOf } from '../../../shared/tools/generate-image.js'
import { workerName } from '../../../shared/tools/worker.js'
import { useToolLabel } from '../../composables/use-tool-label.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { prettyJson } from '../../utils/code-output.js'
import ChatGeneratedImage from './ChatGeneratedImage.vue'
import ChatMarkdown from './ChatMarkdown.vue'
import ChatNestedCalls from './ChatNestedCalls.vue'
import { heldForApproval, skillNameOf, toolStatus } from './part-rules.js'

const props = defineProps<{
  part: ChatPart
  messageId: string
  streaming?: boolean
  /** The run is still writing this part, so its header reads as in progress. */
  live?: boolean
}>()

type NoticePart = Extract<ChatPart, { type: 'notice' }>

const { t } = useI18n()

const chat = useChatSessionContext()

const toolLabel = useToolLabel()

const thinkingTitle = computed(() => (props.live ? t('chat.thinking') : t('chat.thought')))

/** A skill is named by what it is, not by the file the read tool happened to open. */
const headingOf = (part: ChatPart) => {
  if (part.type !== 'tool') {
    return ''
  }

  const skill = skillNameOf(part)

  return skill ? t('chat.skillCall', { name: skill }) : toolLabel(part.name)
}

const toolHeading = computed(() => headingOf(props.part))

/** The ask the run is holding; the card renders in the tool part it names. */
const approval = computed(() => chat.approval.value)

/** This row is the card, not the call: the answer arrives before the call has an output. */
const pendingApproval = computed(() => heldForApproval(props.part, approval.value, props.streaming))

const approvalTitle = computed(() =>
  approval.value?.via
    ? t('chat.approval.nestedTitle', {
        tool: toolLabel(approval.value.tool),
        via: toolLabel(approval.value.via),
      })
    : t('chat.approval.title'),
)

const outputCode = computed(() =>
  props.part.type === 'tool'
    ? prettyJson(props.part.output ?? '')
    : { text: '', language: undefined },
)

const noticeText = (part: NoticePart) => {
  if (part.code !== 'hookMessage') {
    return t(`chat.notice.${part.code}`, { count: part.count })
  }

  return part.translation ? t(part.translation.key, part.translation.params ?? {}) : part.message
}

// A second click is dropped here instead of racing the answer the first one is still sending
const answering = shallowRef(false)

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
  <p
    v-if="part.type === 'thinking' && part.redacted"
    class="flex items-center gap-2 text-sm text-foreground-secondary"
  >
    <ITablerBrain aria-hidden="true" class="size-em shrink-0" />
    <span>{{ t('chat.thoughtRedacted') }}</span>
  </p>

  <PReasoning
    v-else-if="part.type === 'thinking'"
    variant="simple"
    shimmer-variant="tonic"
    :heading="thinkingTitle"
    :expand="false"
    :streaming="live"
  >
    <ChatMarkdown :value="part.text" :streaming="live" compact />
  </PReasoning>

  <PApprovalCard
    v-else-if="pendingApproval"
    :aria-label="approvalTitle"
    :heading="approvalTitle"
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
    <ChatGeneratedImage
      v-if="pictureToolOf(part.name)?.answer"
      :part="part"
      :message-id="messageId"
      :streaming="streaming"
    />

    <ChatNestedCalls
      v-else-if="part.name === codemodeName || part.name === workerName"
      :part="part"
      :streaming="streaming"
    />

    <PToolCall
      v-else
      variant="simple"
      :heading="toolHeading"
      :status="toolStatus(part, streaming)"
      :input="part.input"
      :output="part.output"
      :expand="false"
    >
      <template v-if="part.output" #output>
        <PCodeBlock :content="outputCode.text" :language="outputCode.language" copy-btn="hidden" />
      </template>
    </PToolCall>
  </template>

  <p v-else-if="part.type === 'notice'" class="text-sm text-foreground-secondary">
    {{ noticeText(part) }}
  </p>

  <ChatMarkdown
    v-else-if="part.type === 'text'"
    :value="part.displayText ?? part.text"
    :streaming="live"
  />
</template>
