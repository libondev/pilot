<script setup lang="ts">
import { useDetailsCollapse } from 'pxd/composables/use-details-collapse'
import { shallowRef } from 'vue'

// The fold the chat uses for steps, files and tools: a `<details>` for the semantics and pxd's
// grid-row animation for the height, with the summary supplied as slots.

const props = defineProps<{
  open: boolean
  /** The summary stays pinned while the content scrolls past it (a batch in a long reply). */
  sticky?: boolean
  summaryClass?: string
  contentClass?: string
}>()

const emit = defineEmits<{ 'update:open': [open: boolean] }>()

const contentRef = shallowRef<HTMLElement>()

/** pxd's fold: the `minmax(0, …)` floor is what lets the track reach zero — a bare `0fr` is held
 * open by the content's minimum height. */
const { isOpen, detailsOpen, onDetailsToggle } = useDetailsCollapse(contentRef, () => props.open)

// The click settles the parent's `open`; the composable animates towards whatever it becomes
const toggle = () => emit('update:open', !props.open)
</script>

<template>
  <details class="w-full" :open="detailsOpen" @toggle="onDetailsToggle">
    <summary
      class="gap-2 flex w-max cursor-pointer touch-manipulation list-none appearance-none items-center self-focus-ring bg-background-100 text-foreground-secondary outline-none select-none hover:text-foreground motion-safe:transition-colors"
      :class="[summaryClass, sticky && 'sticky -top-2 z-1']"
      @click.prevent="toggle"
    >
      <slot name="icon" />

      <slot />

      <slot name="meta" />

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
      <div :class="contentClass">
        <slot name="content" />
      </div>
    </div>
  </details>
</template>
