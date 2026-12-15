<script setup lang="ts">
import type { ChatPart } from '../../../shared/chat/chat.js'
import { computed, shallowRef } from 'vue'
import ChatFold from './ChatFold.vue'
import ChatToolMedia from './ChatToolMedia.vue'
import { mediaImagesOf, toolStatus, type ToolMedia } from './part-rules.js'

const props = defineProps<{
  parts: readonly ChatPart[]
  streaming?: boolean
  /** The run is still writing this batch; its header reads as in progress. */
  live?: boolean
  /** Pictures the calls returned; the strip sits outside the fold, so folding keeps them. */
  media?: readonly ToolMedia[]
  messageId: string
}>()

const open = shallowRef(false)

const { t } = useI18n()

const running = computed(() => {
  const { live, parts, streaming } = props

  if (live && parts.at(-1)?.type === 'thinking') {
    return true
  }

  const toolRunning = parts.some((part) => {
    return part.type === 'tool' && toolStatus(part, streaming) === 'running'
  })

  if (toolRunning) {
    return true
  }

  return false
})

const pictures = computed(() => mediaImagesOf(props.media ?? []).length)

const title = computed(() => t('chat.steps.count', { count: props.parts.length }))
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

    <template #content>
      <slot />
    </template>
  </ChatFold>

  <ChatToolMedia v-if="pictures" :message-id="messageId" :media="media ?? []" />
</template>
