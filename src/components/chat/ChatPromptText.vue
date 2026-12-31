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
import { nextTick, onMounted, onUnmounted, shallowRef, watch } from 'vue'
import ITablerChevronDown from '~icons/tabler/chevron-down'
import ChatMarkdown from './ChatMarkdown.vue'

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

onUnmounted(() => pendingMeasures.delete(measure))
</script>

<template>
  <div
    v-if="text"
    class="chat-prompt-text flex bg-inherit min-w-0 flex-col overflow-clip"
    @chat-find-reveal="expand"
  >
    <div
      ref="clipRef"
      class="min-w-0 overflow-hidden"
      :class="{
        'max-h-20': !expanded,
        'chat-prompt-text--faded': !expanded && overflowing,
      }"
    >
      <ChatMarkdown :value="text" searchable compact />
    </div>

    <button
      v-if="overflowing"
      type="button"
      :aria-expanded="expanded"
      class="chat-prompt-text--toggle bg-inherit aria-expanded:sticky aria-expanded:bottom-0 pbs-2 ps-1 w-full flex justify-start cursor-pointer items-center gap-1 self-start text-sm text-foreground-secondary self-focus-ring hover:text-foreground transition-colors motion-reduced:transition-none"
      @click="toggle"
    >
      <span>{{ expanded ? t('chat.prompt.less') : t('chat.prompt.more') }}</span>
      <ITablerChevronDown
        aria-hidden="true"
        class="size-3 transition-transform motion-reduced:transition-none"
        :class="{ 'rotate-180': expanded }"
      />
    </button>
  </div>
</template>

<style>
.chat-prompt-text--faded {
  mask-image: linear-gradient(to bottom, black calc(100% - 3rem), transparent);
}

/* The bubble inherits pre-wrap for plain prompts; markdown soft breaks collapse like the reply. */
.chat-prompt-text .chat-markdown {
  white-space: normal;
}

.chat-prompt-text--toggle[aria-expanded='true']::after {
  content: '';
  position: absolute;
  z-index: -1;
  inset-inline-start: 0;
  top: 0;
  width: 100%;
  height: 200%;
  background: inherit;
  pointer-events: none;
}
</style>
