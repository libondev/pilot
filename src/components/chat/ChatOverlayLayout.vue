<script setup lang="ts">
import { useResizeObserver } from 'pxd/composables/use-resize-observer'
import { onMounted, shallowRef } from 'vue'

withDefaults(
  defineProps<{
    as?: 'section' | 'div'
  }>(),
  {
    as: 'div',
  },
)

const emit = defineEmits<{
  initialSync: []
}>()

const rootRef = shallowRef<HTMLElement>()
const composerContainerRef = shallowRef<HTMLElement>()
let lastComposerHeight = -1

const applyComposerHeight = (rawHeight: number): boolean => {
  const root = rootRef.value

  if (!root) {
    return false
  }

  const height = Math.ceil(rawHeight)

  if (height === lastComposerHeight) {
    return false
  }

  lastComposerHeight = height
  root.style.setProperty('--composer-height', `${height}px`)

  return true
}

useResizeObserver(
  () => composerContainerRef.value,
  (items) => {
    const item = items[0]

    if (!item) {
      return
    }

    const blockSize = item.entry.borderBoxSize?.[0]?.blockSize

    applyComposerHeight(blockSize ?? item.target.getBoundingClientRect().height)
  },
  { box: 'border-box' },
)

onMounted(() => {
  const composerEl = composerContainerRef.value

  if (composerEl && applyComposerHeight(composerEl.getBoundingClientRect().height)) {
    emit('initialSync')
  }
})
</script>

<template>
  <component
    :is="as"
    ref="rootRef"
    class="chat-overlay-layout relative h-full min-h-0 flex flex-col overflow-hidden"
  >
    <slot />

    <div
      ref="composerContainerRef"
      class="chat-composer-container pointer-events-none absolute inset-x-0 bottom-0 z-10 mx-auto flex flex-col px-2 pbe-2 w-full"
    >
      <slot name="composer" />
    </div>

    <slot name="overlay" />
  </component>
</template>

<style>
.chat-overlay-layout {
  --container-max-width: 50rem;
  --composer-min-height: 8rem;
  --composer-height: var(--composer-min-height);
  --composer-clearance: max(var(--composer-min-height), var(--composer-height));
}

.chat-overlay-layout .pxd-stick-to-bottom .pxd-fader--item,
.chat-overlay-layout .pxd-stick-to-bottom--content {
  max-width: var(--container-max-width);
  margin-inline: auto;
}

.chat-overlay-layout .chat-composer-container {
  max-width: calc(var(--container-max-width) + 2rem);
}

.chat-overlay-layout .chat-composer-container::before {
  content: '';
  position: absolute;
  inset: -1rem 0 0;
  z-index: -1;
  pointer-events: none;
  background: linear-gradient(
    to top,
    var(--color-background-100) 0%,
    var(--color-background-100) calc(100% - 1rem),
    transparent 100%
  );
}

.chat-overlay-layout .chat-composer-container > * {
  pointer-events: auto;
}

.chat-overlay-layout .pxd-stick-to-bottom--wrapper {
  padding-inline: 0.75rem;
  padding-block-end: 0;
}

.chat-overlay-layout .pxd-stick-to-bottom--content {
  padding-block-end: calc(var(--composer-clearance) + 1rem);
}

.chat-overlay-layout .pxd-stick-to-bottom--action {
  bottom: calc(var(--composer-height) + 0.25rem);
}
</style>
