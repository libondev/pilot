<script lang="ts">
const pendingMeasures = new Set<() => void>()
let measureFrame = 0

// One frame batches the reads and keeps the button toggle out of the resize callback's frame.
const scheduleMeasure = (measure: () => void) => {
  pendingMeasures.add(measure)

  if (measureFrame) {
    return
  }

  measureFrame = requestAnimationFrame(() => {
    measureFrame = 0
    pendingMeasures.forEach((run) => run())
    pendingMeasures.clear()
  })
}
</script>

<script setup lang="ts">
import { useResizeObserver } from 'pxd/composables/use-resize-observer'
import { nextTick, onMounted, shallowRef, watch } from 'vue'
import ITablerChevronDown from '~icons/tabler/chevron-down'

const props = defineProps<{ text: string }>()

const { t } = useI18n()

const clipRef = shallowRef<HTMLElement>()
const expanded = shallowRef(false)
const overflowing = shallowRef(false)

const measure = () => {
  const clip = clipRef.value

  if (!clip || expanded.value) {
    return
  }

  overflowing.value = clip.scrollHeight > clip.clientHeight + 1
}

const toggle = () => {
  expanded.value = !expanded.value

  if (!expanded.value) {
    void nextTick(measure)
  }
}

const expand = () => {
  expanded.value = true
}

watch(
  () => props.text,
  () => {
    expanded.value = false
    void nextTick(measure)
  },
)

useResizeObserver(clipRef, () => scheduleMeasure(measure))

onMounted(measure)
</script>

<template>
  <div v-if="text" class="chat-prompt-text flex min-w-0 flex-col" @chat-find-reveal="expand">
    <div
      ref="clipRef"
      data-chat-find-body
      class="min-w-0 overflow-hidden"
      :class="{
        'max-h-24': !expanded,
        'chat-prompt-text--faded': !expanded && overflowing,
      }"
    >
      {{ text }}
    </div>

    <button
      v-if="overflowing"
      type="button"
      class="chat-prompt-text--toggle pbs-2 w-full flex justify-start cursor-pointer items-center gap-1 self-start text-xs text-foreground-secondary self-focus-ring hover:text-foreground motion-safe:transition-colors"
      :aria-expanded="expanded"
      @click="toggle"
    >
      <span>{{ expanded ? t('chat.prompt.less') : t('chat.prompt.more') }}</span>
      <ITablerChevronDown
        aria-hidden="true"
        class="size-3 transition-transform"
        :class="{ 'rotate-180': expanded }"
      />
    </button>
  </div>
</template>

<style>
.chat-prompt-text--faded {
  mask-image: linear-gradient(to bottom, black calc(100% - 3rem), transparent);
}
</style>
