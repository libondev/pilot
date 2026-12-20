<script setup lang="ts">
import { useDelayDestroy } from 'pxd/composables/use-delay-destroy'
import { useDetailsCollapse } from 'pxd/composables/use-details-collapse'
import { useMotionReduced } from 'pxd/composables/use-motion-reduce'
import { shallowRef, watch } from 'vue'

// The fold the chat uses for steps, files and tools: a `<details>` for the semantics and pxd's
// grid-row animation for the height, with the summary supplied as slots.

const props = defineProps<{
  open: boolean
  sticky?: boolean
  summaryClass?: string
  contentClass?: string
}>()

const emit = defineEmits<{ 'update:open': [open: boolean] }>()

const contentRef = shallowRef<HTMLElement>()

const { isOpen, detailsOpen, onDetailsToggle } = useDetailsCollapse(contentRef, () => props.open)
const revealContentOverflow = shallowRef(isOpen.value)
const motionReduced = useMotionReduced()

const { render, show, hide } = useDelayDestroy(isOpen, { delay: 3000 })

watch(isOpen, (value) => void (value ? show() : hide()))

watch(isOpen, (value) => {
  if (!value) {
    revealContentOverflow.value = false
    return
  }

  revealContentOverflow.value = motionReduced.value
})

watch(motionReduced, (reduced) => {
  if (reduced && isOpen.value) {
    revealContentOverflow.value = true
  }
})

const onContentTransitionEnd = (event: TransitionEvent) => {
  if (
    event.target === event.currentTarget &&
    event.propertyName === 'grid-template-rows' &&
    isOpen.value
  ) {
    revealContentOverflow.value = true
  }
}

const onContentTransitionCancel = (event: TransitionEvent) => {
  if (
    event.target === event.currentTarget &&
    event.propertyName === 'grid-template-rows' &&
    isOpen.value
  ) {
    revealContentOverflow.value = true
  }
}

const toggle = () => emit('update:open', !props.open)
</script>

<template>
  <details class="w-full max-w-full chat-fold" :open="detailsOpen" @toggle="onDetailsToggle">
    <summary
      class="gap-2 flex min-h-5 cursor-pointer touch-manipulation list-none appearance-none items-center rounded-sm self-focus-ring max-w-full bg-background-100 text-sm text-foreground-secondary outline-none select-none hover:text-foreground motion-safe:transition-colors"
      :class="[summaryClass, sticky && 'sticky top-2 z-1']"
      @click.prevent="toggle"
    >
      <slot name="icon" />

      <slot />

      <slot name="meta" />

      <ITablerChevronRight
        class="size-em shrink-0 motion-safe:transition-transform"
        :class="{ 'rotate-90': isOpen }"
      />
    </summary>

    <div
      ref="contentRef"
      class="grid grid-cols-[minmax(0,1fr)] motion-safe:transition-[grid-template-rows]"
      :class="[
        isOpen ? 'grid-rows-[minmax(0,1fr)]' : 'grid-rows-[minmax(0,0fr)]',
        isOpen && revealContentOverflow ? 'overflow-visible' : 'overflow-hidden',
      ]"
      @transitionend="onContentTransitionEnd"
      @transitioncancel="onContentTransitionCancel"
    >
      <div v-if="render" class="min-w-0" :class="contentClass">
        <slot name="content" />
      </div>
    </div>
  </details>
</template>

<style>
.chat-fold[open] .sticky::before {
  content: '';
  position: absolute;
  top: -0.5rem;
  left: -0.5rem;
  width: 60rem;
  height: calc(100% + 0.75rem);
  z-index: -1;
  background-color: var(--color-background-100);
}
</style>
