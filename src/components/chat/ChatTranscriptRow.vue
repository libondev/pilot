<script lang="ts">
import type { ChatFileChange, ChatMessage } from '../../../shared/chat/chat.js'

const emptyFiles: readonly ChatFileChange[] = []

const hasAgentRefs = (message: ChatMessage): boolean => {
  const parts = message.parts

  if (!parts) {
    return false
  }

  const isAssistantMessage = message.role === 'assistant'

  for (const part of parts) {
    if (isAssistantMessage) {
      if (part.type === 'prompt' && part.agentRefs?.length) {
        return true
      }
    } else if (part.type === 'agent-ref') {
      return true
    }
  }

  return false
}
</script>

<script setup lang="ts">
import { isNil } from 'pxd/utils/is'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ITablerChevronLeft from '~icons/tabler/chevron-left'
import ITablerChevronRight from '~icons/tabler/chevron-right'
import ITablerHistory from '~icons/tabler/history'
import ITablerPlayerPlay from '~icons/tabler/player-play'
import { isWakeupMessage, outputRateOf, promptTextOf } from '../../../shared/chat/chat.js'
import { useDurationText, useMessageTime } from '../../composables/use-message-time.js'
import { useChatRowContext } from './chat-row-context.js'
import ChatFileChanges from './ChatFileChanges.vue'
import ChatHistoryMessage from './ChatHistoryMessage.vue'
import ChatMarkdown from './ChatMarkdown.vue'
import {
  canContinueReply,
  canCopyReply,
  canRegenerateReply,
  changesFor,
  changesSeqOf,
  hasReplyText,
  hasVariants,
} from './message-capabilities.js'

const props = defineProps<{
  message: ChatMessage
}>()

const ctx = useChatRowContext()
const { t } = useI18n()
const messageTime = useMessageTime()
const durationText = useDurationText()

const isAssistant = computed(() => props.message.role === 'assistant')
const isPrompt = computed(
  () => props.message.role !== 'assistant' && !isWakeupMessage(props.message),
)
const promptText = computed(() => (isPrompt.value ? promptTextOf(props.message) : ''))

const rowSubagents = computed(() => (hasAgentRefs(props.message) ? ctx.subagents.value : undefined))

const files = computed(() => (isAssistant.value ? changesFor(props.message) : emptyFiles))
const changesSeq = computed(() => (isAssistant.value ? changesSeqOf(props.message) : 0))

const replyHasText = computed(() => hasReplyText(props.message))
const copyable = computed(() => canCopyReply(props.message))
const isForking = computed(() => replyHasText.value && !isNil(ctx.forkingSeq.value))
const showVariants = computed(() => hasVariants(props.message))
const variantDisabled = computed(() =>
  showVariants.value ? ctx.switchingVariant.value || ctx.streaming.value : false,
)

// Only the previous/next tail reply flips when `lastReplyId` changes; every older row stays false.
const isLastReply = computed(() => isAssistant.value && ctx.lastReplyId.value === props.message.id)

const showContinue = computed(
  () => isLastReply.value && ctx.writable.value && canContinueReply(props.message),
)
const showRegenerate = computed(
  () => isLastReply.value && ctx.writable.value && canRegenerateReply(props.message),
)

const duration = computed(() =>
  isAssistant.value && !isNil(props.message.durationMs)
    ? durationText(props.message.durationMs)
    : undefined,
)

const rate = computed(() => {
  if (!isAssistant.value) {
    return undefined
  }

  const value = outputRateOf(props.message)

  return value == null ? undefined : t('chat.outputSpeed', { rate: value.toFixed(1) })
})

const createdTime = computed(() => (isAssistant.value ? messageTime(props.message.createdAt) : ''))

const showRewind = computed(() => isPrompt.value && !ctx.streaming.value && ctx.writable.value)

const activeCompaction = computed(() =>
  ctx.compactionPoint.value?.compactedSeq === props.message.seq
    ? ctx.compactionPoint.value
    : undefined,
)

const compactionOpen = computed(() =>
  activeCompaction.value ? ctx.compactionSummaryOpen.value : false,
)
</script>

<template>
  <ChatHistoryMessage :message="message" :subagents="rowSubagents">
    <template v-if="isAssistant && files.length" #reply-after>
      <ChatFileChanges class="mbs-1" :files="files" :seq="changesSeq" />
    </template>

    <template v-if="isAssistant" #reply-footer>
      <div
        class="flex min-h-6 min-w-0 max-w-full items-center gap-1 text-foreground-secondary has-[button:first-child]:-ms-1"
      >
        <template v-if="showVariants">
          <PButton
            icon-only
            size="xxs"
            variant="ghost"
            class="shrink-0"
            :disabled="variantDisabled"
            :title="t('chat.previousVersion')"
            @click="ctx.switchVariant(message.id, -1, $event)"
          >
            <ITablerChevronLeft class="text-gray-900" />
          </PButton>

          <span class="meta-info-item shrink-0">
            {{ (message.variantIndex ?? 0) + 1 }} / {{ message.variantCount }}
          </span>

          <PButton
            icon-only
            size="xxs"
            variant="ghost"
            class="shrink-0"
            :disabled="variantDisabled"
            :title="t('chat.nextVersion')"
            @click="ctx.switchVariant(message.id, 1, $event)"
          >
            <ITablerChevronRight class="text-gray-900" />
          </PButton>
        </template>

        <PButton
          v-if="showContinue"
          icon-only
          size="xxs"
          variant="ghost"
          class="shrink-0"
          :disabled="ctx.continuing.value"
          :title="t('chat.continue')"
          @click="ctx.continueReply(message.id)"
        >
          <ITablerPlayerPlay class="text-gray-900 -ms-0.5" />
        </PButton>

        <PCopyButton
          v-if="copyable"
          icon
          size="xxs"
          variant="ghost"
          class="shrink-0 text-gray-900"
          :title="t('chat.copy')"
          :content="message.content"
        />

        <PButton
          v-if="replyHasText"
          icon-only
          size="xxs"
          variant="ghost"
          class="shrink-0"
          :disabled="isForking"
          :title="t('chat.fork')"
          @click="ctx.fork(message.seq)"
        >
          <ITablerGitFork class="text-gray-900" />
        </PButton>

        <PButton
          v-if="showRegenerate"
          icon-only
          size="xxs"
          variant="ghost"
          class="shrink-0"
          :disabled="ctx.regenerating.value"
          :title="t('chat.regenerate')"
          @click="ctx.regenerate(message.id)"
        >
          <ITablerRefresh class="text-gray-900" />
        </PButton>

        <span v-if="duration" class="meta-info-item ms-1 shrink-0">
          {{ duration }}
        </span>

        <span v-if="rate" class="meta-info-item shrink-0">
          {{ rate }}
        </span>

        <span v-if="message.model" class="meta-info-item min-w-0 truncate">
          {{ message.model.providerId }}/{{ message.model.modelId }}
        </span>

        <span class="meta-info-item shrink-0">{{ createdTime }}</span>
      </div>
    </template>

    <template v-if="isPrompt" #prompt-footer>
      <PButton
        v-if="showRewind"
        icon-only
        size="xxs"
        variant="ghost"
        class="text-gray-900"
        :title="t('chat.rollback')"
        @click="ctx.rewind(message)"
      >
        <ITablerArrowBackUp />
      </PButton>

      <PCopyButton
        icon
        size="xxs"
        variant="ghost"
        class="text-gray-900"
        :content="promptText"
        :title="t('chat.copy')"
      />
    </template>
  </ChatHistoryMessage>

  <div v-if="activeCompaction" class="flex flex-col gap-2 py-2">
    <div class="flex items-center gap-2 text-xs text-foreground-secondary">
      <div class="border-t flex-1" />

      <ITablerHistory aria-hidden="true" class="size-em shrink-0" />
      <span class="min-w-0 text-center">{{ ctx.compactionLabel.value }}</span>

      <PButton
        size="xxs"
        variant="ghost"
        :aria-expanded="compactionOpen"
        @click="ctx.toggleCompactionSummary(activeCompaction)"
      >
        {{ compactionOpen ? t('chat.context.hideSummary') : t('chat.context.showSummary') }}
      </PButton>

      <div class="border-t flex-1" />
    </div>

    <div v-if="compactionOpen" class="rounded-xl border bg-background-100 px-3.5 py-2.5">
      <ChatMarkdown
        v-for="(segment, index) in activeCompaction.segments"
        :key="index"
        :value="segment.summary"
        compact
      />
    </div>
  </div>
</template>
