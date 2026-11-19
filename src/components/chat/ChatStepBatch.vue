<script setup lang="ts">
import type { ChatPart, ChatToolPart } from '../../../shared/chat/chat.js'
import { useDetailsCollapse } from 'pxd/composables/use-details-collapse'
import { computed, ref, shallowRef, watch } from 'vue'
import { toolStatus } from './part-rules.js'

const props = defineProps<{
  /** The steps this fold summarizes; the rows themselves come in through the default slot. */
  parts: readonly ChatPart[]
  streaming?: boolean
  /** The run is still writing this batch, so it stays open unless the reader closed it. */
  live?: boolean
}>()

const { t } = useI18n()

const toolParts = computed(() =>
  props.parts.filter((part): part is ChatToolPart => part.type === 'tool'),
)

const failed = computed(
  () => toolParts.value.filter((part) => toolStatus(part, props.streaming) === 'error').length,
)

const running = computed(() =>
  toolParts.value.some((part) => toolStatus(part, props.streaming) === 'running'),
)

// A folded call keeps its pictures and sources: the header has to say they are in there
const pictures = computed(() =>
  toolParts.value.reduce((sum, part) => sum + (part.images?.length ?? 0), 0),
)

// Naming what the batch is made of reads better than "6 steps" for a run of one kind
const title = computed(() => {
  const count = props.parts.length
  const tools = toolParts.value.length

  if (tools === 0) {
    return t('chat.steps.thoughts', { count })
  }

  return tools === count ? t('chat.steps.tools', { count }) : t('chat.steps.count', { count })
})

/** How this batch wants to stand. A click settles it; until then it follows the run. */
const open = ref(props.live === true)

const touched = ref(false)

const contentRef = shallowRef<HTMLElement>()

/**
 * pxd's own fold, the one `PCollapse` and `PToolCall` use: a `minmax(0, 1fr)` row that animates to
 * `minmax(0, 0fr)`, with the content hidden only once that row has finished collapsing. The
 * `minmax(0, …)` floor is what lets the track reach zero — a bare `0fr` is held open by the
 * content's minimum height, which is what left a sliver of the list showing under a folded batch.
 * Under reduced motion the transition is gone, so the composable reads a duration of zero and
 * hides the content in the same frame.
 */
const { isOpen, detailsOpen, onDetailsToggle } = useDetailsCollapse(contentRef, () => open.value)

const toggle = () => {
  touched.value = true
  open.value = !open.value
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
  <details class="w-full" :open="detailsOpen" @toggle="onDetailsToggle">
    <summary
      class="gap-2 text-sm flex w-max cursor-pointer touch-manipulation list-none appearance-none items-center self-focus-ring text-foreground-secondary outline-none select-none hover:text-foreground motion-safe:transition-colors"
      @click.prevent="toggle"
    >
      <ITablerLoader2
        v-if="running"
        class="size-em shrink-0 text-blue-900 motion-safe:animate-spin"
      />
      <ITablerTool v-else class="size-em shrink-0" />

      <span class="min-w-0 truncate leading-none">{{ title }}</span>

      <span v-if="running && !failed" class="shrink-0 leading-none">
        {{ t('chat.steps.running') }}
      </span>

      <span v-if="failed" class="text-red-900 shrink-0 leading-none">
        {{ t('chat.steps.failed', { count: failed }) }}
      </span>

      <span v-if="pictures" class="shrink-0 leading-none">
        {{ t('chat.steps.images', { count: pictures }) }}
      </span>

      <ITablerChevronRight
        class="ms-auto size-em shrink-0 opacity-60 motion-safe:transition-transform"
        :class="{ 'rotate-90': isOpen }"
      />
    </summary>

    <div
      ref="contentRef"
      class="grid-template-cols-1fr grid overflow-hidden motion-safe:transition-[grid-template-rows]"
      :class="isOpen ? 'grid-template-rows-1fr' : 'grid-template-rows-0fr'"
    >
      <div class="flex flex-col gap-0.5 items-start pbs-1">
        <slot />
      </div>
    </div>
  </details>
</template>
