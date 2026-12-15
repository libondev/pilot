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

const { render, show, hide } = useDelayDestroy(isOpen, { delay: 3000 })

watch(isOpen, (value) => void (value ? show() : hide()))

const toggle = () => emit('update:open', !props.open)
</script>

<template>
  <details class="w-full chat-fold" :open="detailsOpen" @toggle="onDetailsToggle">
    <summary
      class="gap-2 flex min-h-5 cursor-pointer touch-manipulation list-none appearance-none items-center self-focus-ring bg-background-100 text-foreground-secondary outline-none select-none hover:text-foreground motion-safe:transition-colors"
      :class="[summaryClass, sticky && 'sticky top-4 z-1']"
      @click.prevent="toggle"
    >
      <slot name="icon" />

      <slot />

      <slot name="meta" />

      <ITablerChevronRight
        class="size-em shrink-0 opacity-60 motion-safe:transition-transform -mbs-px"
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

<style>
.chat-fold[open] .sticky::before {
  content: '';
  position: absolute;
  top: 50%;
  left: -0.5rem;
  width: 60rem;
  height: 200%;
  z-index: -1;
  transform: translateY(-65%);
  background-color: var(--color-background-100);
}
</style>
