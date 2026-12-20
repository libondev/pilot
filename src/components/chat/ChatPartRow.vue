<script setup lang="ts">
import type { ChatApprovalDecision, ChatPart, ChatToolPart } from '../../../shared/chat/chat.js'
import { computed, shallowRef } from 'vue'
import ITablerBrain from '~icons/tabler/brain'
import { codemodeName } from '../../../shared/tools/codemode.js'
import { pictureToolOf } from '../../../shared/tools/generate-image.js'
import { workerName } from '../../../shared/tools/worker.js'
import { useConnectionDisplay } from '../../composables/use-connection-display.js'
import { useToolLabel } from '../../composables/use-tool-label.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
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
const { environmentText } = useConnectionDisplay()

const thinkingTitle = computed(() => (props.live ? t('chat.thinking') : t('chat.thought')))

/** A skill is named by what it is, not by the file the read tool happened to open. */
const headingOf = (part: ChatPart) => {
  if (part.type !== 'tool') {
    return ''
  }

  const skill = skillNameOf(part)

  return skill ? t('chat.skillCall', { name: skill }) : toolLabel(part.name)
}

const toolEnvironment = computed(() =>
  props.part.type === 'tool' ? props.part.environment : undefined,
)

const toolHeading = computed(() => {
  const base = headingOf(props.part)

  return toolEnvironment.value ? `${base} · ${environmentText(toolEnvironment.value)}` : base
})

/** A bash card shows its command line instead of the raw JSON arguments. */
const commandOf = (part: ChatToolPart) => {
  try {
    const parsed: unknown = JSON.parse(part.input)

    if (parsed && typeof parsed === 'object' && 'command' in parsed) {
      const command = (parsed as { command?: unknown }).command

      if (typeof command === 'string') {
        return command
      }
    }
  } catch {
    // Not JSON; show the stored text as it is
  }

  return part.input
}

const toolCommand = computed(() => (props.part.type === 'tool' ? commandOf(props.part) : ''))

/** The ask the run is holding; the card renders in the tool part it names. */
const approval = computed(() => (props.streaming ? chat.approval.value : undefined))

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
    :variant="approval!.reason === 'dangerous' ? 'error' : 'warning'"
    :loading="answering"
    :rememberable="approval!.rememberable"
    :remember-label="t('chat.approval.always')"
    :data-agent-confirm="t('chat.approval.confirm')"
    @decide="onDecide"
  >
    <div class="flex flex-col gap-2">
      <div
        v-if="toolEnvironment"
        class="flex min-w-0 items-center gap-1.5 text-xs text-foreground-secondary"
      >
        <PTag size="sm" variant="blue-subtle">{{ environmentText(toolEnvironment) }}</PTag>
        <span class="min-w-0 truncate font-mono" :title="toolEnvironment.cwd">
          {{ toolEnvironment.cwd }}
        </span>
      </div>

      <pre
        class="m-0 overflow-x-auto rounded-lg border border-gray-alpha-300 bg-gray-200 p-3 font-mono text-xs leading-tight whitespace-pre-wrap break-words"
        >{{ approval!.command.join('\n') }}</pre>
    </div>
  </PApprovalCard>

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

    <template v-else-if="toolEnvironment">
      <PToolCall
        variant="simple"
        :heading="toolHeading"
        :status="toolStatus(part, streaming)"
        :input="part.input"
        :output="part.output"
        :expand="false"
      >
        <template #input>
          <div class="flex flex-col gap-2">
            <pre
              class="m-0 whitespace-pre-wrap break-words rounded-lg border border-gray-alpha-300 bg-gray-200 p-3 font-mono text-xs leading-tight"
            >
$ {{ toolCommand }}</pre>

            <div class="flex min-w-0 items-center gap-1.5 text-xs text-foreground-secondary">
              <PTag size="sm" variant="blue-subtle">{{ environmentText(toolEnvironment) }}</PTag>
              <span class="min-w-0 truncate font-mono" :title="toolEnvironment.cwd">
                {{ toolEnvironment.cwd }}
              </span>
            </div>
          </div>
        </template>
      </PToolCall>
    </template>

    <PToolCall
      v-else
      variant="simple"
      :heading="toolHeading"
      :status="toolStatus(part, streaming)"
      :input="part.input"
      :output="part.output"
      :expand="false"
    />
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
