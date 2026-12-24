<script setup lang="ts">
import type { ChatEffortLevel, ChatModelRef } from '../../../shared/chat/chat.js'
import { computed, shallowRef, watch } from 'vue'
import { clampEffortLevel, isChatEffortLevel } from '../../../shared/chat/chat.js'
import { modelValueOf, parseModelValue } from '../../../shared/chat/chat.js'
import { chatModelOptions } from '../../composables/chat/catalog.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'

defineProps<{
  modelValue: ChatModelRef | null | undefined
}>()

const emits = defineEmits<{
  'update:modelValue': [value: ChatModelRef]
}>()

const {
  setEffort,
  chat: activeChat,
  effort: chatEffort,
  effortLevels: chatEffortLevels,
  effortLabels: chatEffortLabels,
} = useChatSessionContext()

// The level id is the label unless the model renamed it. `default` is the app's own mark, never
// looked up or translated.
const effortLabel = (level: ChatEffortLevel) =>
  level === 'default' ? level : (chatEffortLabels.value[level] ?? level)

const effectiveEffort = computed<ChatEffortLevel>(() =>
  clampEffortLevel(chatEffort.value, chatEffortLevels.value),
)

/** `default` ahead of the model's own stops; an empty list is what hides the slider. */
const sliderLevels = computed<ChatEffortLevel[]>(() =>
  chatEffortLevels.value.length ? ['default', ...chatEffortLevels.value] : [],
)

const draggedEffort = shallowRef<ChatEffortLevel | null>(null)

const particlesEffort = ['ultra', 'max']

const effortColors: Record<ChatEffortLevel, string> = {
  default: 'var(--color-gray-800)',
  off: 'var(--color-gray-800)',
  minimal: 'var(--color-teal-800)',
  low: 'var(--color-blue-700)',
  medium: 'var(--color-purple-700)',
  high: 'var(--color-pink-800)',
  xhigh: 'var(--color-red-800)',
  max: 'linear-gradient(90deg in oklab, var(--color-blue-700), var(--color-purple-700), var(--color-pink-800), var(--color-red-800), var(--color-amber-800))',
}
const effortView = computed(() => {
  const levels = sliderLevels.value
  const color = effortColors[effectiveEffort.value]

  return {
    options: levels.map((level) => ({ label: effortLabel(level), value: level })),
    colors: Object.fromEntries(levels.map((level, index) => [index, effortColors[level]])),
    textStyle: color.startsWith('linear-gradient(')
      ? { backgroundImage: color }
      : { backgroundColor: color },
  }
})

const setDraggedEffort = (value: string | number) => {
  draggedEffort.value = isChatEffortLevel(value) ? value : null
}

const changeEffort = (value: string | number) => {
  if (isChatEffortLevel(value)) {
    void setEffort(value)
  }
}

const change = (value: unknown) => {
  const model = parseModelValue(value)

  if (model) {
    emits('update:modelValue', model)
  }
}

watch(
  () => effectiveEffort.value,
  () => {
    draggedEffort.value = null
  },
)
</script>

<template>
  <PSelect
    filterable
    data-press-ok
    variant="ghost"
    position="top-start"
    :suffix-icon="false"
    :match-width="false"
    class="chat-model-select w-max"
    trigger-class="text-[0.8125rem]"
    :search-placeholder="$t('chat.mention.search')"
    :model-value="modelValueOf(modelValue)"
    :options="chatModelOptions"
    :placeholder="$t('chat.model')"
    @update:model-value="change"
  >
    <template #prefix>
      <ITablerCodeAi />
    </template>

    <template #suffix>
      <span
        v-if="sliderLevels.length"
        class="font-medium bg-clip-text text-transparent flex items-center gap-1 tracking-tight capitalize"
        :style="effortView.textStyle"
      >
        {{ effortLabel(effectiveEffort) }}
      </span>
    </template>

    <template v-if="sliderLevels.length" #footer>
      <div class="px-1 pb-1.5">
        <div class="text-xs mbe-1.5 text-foreground-secondary">
          {{ $t('chat.effort.label') }}
        </div>

        <PEffortSlider
          :key="`${activeChat?.session.id}:${modelValueOf(modelValue)}`"
          class="capitalize"
          :colors="effortView.colors"
          :options="effortView.options"
          :particles="particlesEffort.includes(draggedEffort ?? effectiveEffort)"
          :model-value="draggedEffort ?? effectiveEffort"
          @update:model-value="setDraggedEffort"
          @change="changeEffort"
        />
      </div>
    </template>
  </PSelect>
</template>
