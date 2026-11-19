<script setup lang="ts">
import type { ChatModelRef, ChatThinkingLevel } from '../../../shared/chat/chat.js'
import { computed, shallowRef, watch } from 'vue'
import { clampThinkingLevel, isChatThinkingLevel } from '../../../shared/chat/chat.js'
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

const effortLabel = (level: ChatThinkingLevel) => chatEffortLabels.value[level] ?? level

const effectiveEffort = computed<ChatThinkingLevel>(() =>
  clampThinkingLevel(chatEffort.value, chatEffortLevels.value),
)

const draggedEffort = shallowRef<ChatThinkingLevel | null>(null)

const particlesEffort = ['ultra', 'max']

const effortColors: Record<ChatThinkingLevel, string> = {
  off: 'var(--color-gray-700)',
  minimal: 'var(--color-green-700)',
  low: 'var(--color-teal-700)',
  medium: 'var(--color-blue-700)',
  high: 'var(--color-purple-700)',
  xhigh: 'var(--color-red-800)',
  max: 'linear-gradient(45deg, var(--color-teal-700), var(--color-blue-700), var(--color-pink-700), var(--color-red-800), var(--color-amber-700))',
}
const effortView = computed(() => {
  const levels = chatEffortLevels.value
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
  draggedEffort.value = isChatThinkingLevel(value) ? value : null
}

const changeEffort = (value: string | number) => {
  if (isChatThinkingLevel(value)) {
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
    variant="ghost"
    :suffix-icon="false"
    position="top-start"
    class="chat-model-select"
    :filter-placeholder="$t('chat.mention.search')"
    :model-value="modelValueOf(modelValue)"
    :options="chatModelOptions"
    :fill-trigger-width="false"
    :placeholder="$t('chat.model')"
    @update:model-value="change"
  >
    <template #prefix>
      <ITablerCodeAi />
    </template>

    <template #suffix>
      <span
        v-if="chatEffortLevels.length"
        class="font-medium bg-clip-text text-transparent flex items-center gap-1 capitalize"
        :style="effortView.textStyle"
      >
        {{ effortLabel(effectiveEffort) }}
      </span>
    </template>

    <template v-if="chatEffortLevels.length" #footer>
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
