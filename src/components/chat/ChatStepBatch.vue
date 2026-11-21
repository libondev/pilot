<script setup lang="ts">
import type { ChatPart, ChatToolPart } from '../../../shared/chat/chat.js'
import { computed, ref, watch } from 'vue'
import ChatFold from './ChatFold.vue'
import ChatToolMedia from './ChatToolMedia.vue'
import { mediaImagesOf, toolStatus, type ToolMedia } from './part-rules.js'

const props = defineProps<{
  /** The steps this fold summarizes; the rows themselves come in through the default slot. */
  parts: readonly ChatPart[]
  streaming?: boolean
  /** The run is still writing this batch, so it stays open unless the reader closed it. */
  live?: boolean
  /** Pictures the batch's calls returned; the strip sits outside the fold, so folding keeps them. */
  media?: readonly ToolMedia[]
  messageId: string
}>()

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

// The strip stays under the fold, so the header only has to say the pictures are there
const pictures = computed(() => mediaImagesOf(props.media ?? []).length)

// Naming what the batch is made of reads better than "6 steps" for a run of one kind
const title = computed(() => {
  const count = props.parts.length
  const tools = toolParts.value.length
  // A script's own calls are the work this batch actually did, so they belong in the summary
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

/** How this batch wants to stand. A click settles it; until then it follows the run. */
const open = ref(props.live === true)

const touched = ref(false)

// A click is the reader's own choice, so the run no longer moves the fold after it
const setOpen = (value: boolean) => {
  touched.value = true
  open.value = value
}

// A batch folds once the run moves past it, unless its reader opened or closed it themselves
watch(
  () => props.live === true,
  (live) => {
    if (!touched.value) {
      open.value = live
    }
  },
)
</script>

<template>
  <ChatFold
    :open="open"
    sticky
    summary-class="chat-step-batch w-max text-sm"
    content-class="flex flex-col gap-0.5 items-start pbs-1.5"
    @update:open="setOpen"
  >
    <template #icon>
      <PSpinner v-if="running" class="size-em shrink-0 text-blue-900" />
      <ITablerTool v-else class="size-em shrink-0" />
    </template>

    <span class="min-w-0 truncate leading-none tabular-nums">{{ title }}</span>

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
  width: 200%;
  height: 200%;
  z-index: -1;
  transform: translateY(-50%);
  background-color: var(--color-background-100);
}
</style>
