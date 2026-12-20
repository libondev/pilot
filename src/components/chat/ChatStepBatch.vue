<script setup lang="ts">
import type { ChatPart } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import ChatToolMedia from './ChatToolMedia.vue'
import { toolStatus, type ToolMedia } from './part-rules.js'

const props = defineProps<{
  parts: readonly ChatPart[]
  streaming?: boolean
  /** The run is still writing this batch; its header reads as in progress. */
  live?: boolean
  /** Pictures the calls returned; the strip sits outside the fold, so folding keeps them. */
  media?: readonly ToolMedia[]
  messageId: string
}>()

const { t } = useI18n()

const running = computed(() => {
  const { live, parts, streaming } = props

  return (
    (live === true && parts.at(-1)?.type === 'thinking') ||
    parts.some((part) => part.type === 'tool' && toolStatus(part, streaming) === 'running')
  )
})

const hasMedia = computed(() => (props.media ?? []).some((group) => group.images.length > 0))

const title = computed(() => t('chat.steps.count', { count: props.parts.length }))
</script>

<template>
  <PDisclosure
    class="chat-fold"
    variant="simple"
    :expand="false"
    unmount
    summary-class="min-h-5 max-w-full bg-background-100 sticky top-2 z-1"
  >
    <template #header>
      <ITablerLoader
        v-if="running"
        class="size-em shrink-0 text-blue-900 motion-safe:animate-spin"
      />
      <ITablerTool v-else class="size-em shrink-0" />

      <span class="min-w-0 truncate">{{ title }}</span>
    </template>

    <template #toggle="{ isOpen }">
      <ITablerChevronRight
        class="size-em shrink-0 motion-safe:transition-transform"
        :class="{ 'rotate-90': isOpen }"
      />
    </template>

    <template #default>
      <div class="min-w-0 flex flex-col gap-1 items-start pbs-2">
        <slot />
      </div>
    </template>
  </PDisclosure>

  <ChatToolMedia v-if="hasMedia" :message-id="messageId" :media="media ?? []" />
</template>

<style>
.chat-fold[open] .sticky::before {
  content: '';
  position: absolute;
  top: -0.5rem;
  left: -0.5rem;
  width: 58rem;
  height: calc(100% + 0.75rem);
  z-index: -1;
  background-color: var(--color-background-100);
}
</style>
