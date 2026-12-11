<script setup lang="ts">
import type { ChatPart, ChatToolPart } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import ChatFold from './ChatFold.vue'
import ChatToolMedia from './ChatToolMedia.vue'
import { mediaImagesOf, toolStatus, type ToolMedia } from './part-rules.js'

const props = defineProps<{
  /** The steps this fold summarizes; the rows come in through the default slot. */
  parts: readonly ChatPart[]
  streaming?: boolean
  /** The run is still writing this batch; its header reads as in progress. */
  live?: boolean
  /** Pictures the calls returned; the strip sits outside the fold, so folding keeps them. */
  media?: readonly ToolMedia[]
  messageId: string
}>()

const open = ref(false)

const { t } = useI18n()

const toolParts = computed(() =>
  props.parts.filter((part): part is ChatToolPart => part.type === 'tool'),
)

const failed = computed(
  () => toolParts.value.filter((part) => toolStatus(part, props.streaming) === 'error').length,
)

const thinking = computed(() => props.live === true && props.parts.at(-1)?.type === 'thinking')

const running = computed(
  () =>
    thinking.value ||
    toolParts.value.some((part) => toolStatus(part, props.streaming) === 'running'),
)

const pictures = computed(() => mediaImagesOf(props.media ?? []).length)

const title = computed(() => {
  const count = props.parts.length
  const tools = toolParts.value.length
  // A script's own calls are the work the batch did, so they belong in the summary
  const calls = toolParts.value.reduce((total, part) => total + (part.calls?.length ?? 0), 0)

  if (tools === 0) {
    return t('chat.steps.thoughts', { count })
  }

  if (calls > 0) {
    return t(tools === count ? 'chat.steps.toolsWithCalls' : 'chat.steps.countWithCalls', {
      count: tools === count ? tools : count,
      calls,
    })
  }

  return tools === count ? t('chat.steps.tools', { count }) : t('chat.steps.count', { count })
})
</script>

<template>
  <ChatFold
    :open="open"
    sticky
    summary-class="chat-step-batch w-max text-sm"
    content-class="flex flex-col gap-1 items-start pbs-1"
    @update:open="open = $event"
  >
    <template #icon>
      <ITablerLoader
        v-if="running"
        class="size-em block shrink-0 text-blue-900 motion-safe:animate-spin"
      />
      <ITablerTool v-else class="size-em block shrink-0" />
    </template>

    <span class="min-w-0 tabular-nums truncate">{{ title }}</span>

    <template #meta>
      <span v-if="failed" class="text-red-900 shrink-0 leading-none">
        {{ t('chat.steps.failed', { count: failed }) }}
      </span>

      <span v-if="pictures" class="shrink-0 leading-none">
        {{ t('chat.steps.images', { count: pictures }) }}
      </span>
    </template>

    <template #content>
      <slot />
    </template>
  </ChatFold>

  <ChatToolMedia v-if="pictures" :message-id="messageId" :media="media ?? []" />
</template>

<style>
.chat-step-batch::before {
  content: '';
  position: absolute;
  top: 50%;
  left: -0.5rem;
  width: 100vw;
  height: 150%;
  z-index: -1;
  transform: translateY(-50%);
  background-color: var(--color-background-100);
}
</style>
