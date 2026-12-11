<script setup lang="ts">
import { useDelayDestroy } from 'pxd/composables/use-delay-destroy'
import { useDetailsCollapse } from 'pxd/composables/use-details-collapse'
import { shallowRef, watch } from 'vue'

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

const { isOpen, detailsOpen, onDetailsToggle } = useDetailsCollapse(contentRef, () => props.open)

// A fold undone at once reopens for free while the content is still mounted after it closes.
const { render, show, hide } = useDelayDestroy(isOpen, { delay: 5000 })

watch(isOpen, (value) => void (value ? show() : hide()))

const toggle = () => emit('update:open', !props.open)
</script>

<template>
  <details class="w-full" :open="detailsOpen" @toggle="onDetailsToggle">
    <summary
      class="gap-2 flex w-max cursor-pointer touch-manipulation list-none appearance-none items-center self-focus-ring bg-background-100 text-foreground-secondary outline-none select-none hover:text-foreground motion-safe:transition-colors"
      :class="[summaryClass, sticky && 'sticky top-2 z-1']"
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
      :class="isOpen ? 'grid-rows-[minmax(0,1fr)]' : 'grid-rows-[minmax(0,0fr)]'"
    >
      <div v-if="render" :class="contentClass">
        <slot name="content" />
      </div>
    </div>
  </details>
</template>
