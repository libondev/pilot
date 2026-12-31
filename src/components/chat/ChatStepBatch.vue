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

const hasMedia = computed(() => (props.media ?? []).some((group) => group.images.length > 0))

const title = computed(() => t('chat.steps.count', { count: props.parts.length }))
</script>

<template>
  <PDisclosure variant="simple" :expand="false" unmount>
    <template #header>
      <ITablerTool class="size-em shrink-0" />

      <span class="min-w-0 truncate">{{ title }}</span>
    </template>

    <template #default>
      <div class="min-w-0 flex flex-col gap-1.5 items-start pbs-1.5">
        <slot />
      </div>
    </template>
  </PDisclosure>

  <ChatToolMedia v-if="hasMedia" :message-id="messageId" :media="media ?? []" />
</template>
