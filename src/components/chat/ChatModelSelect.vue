<script setup lang="ts">
import type { ChatModelRef, ChatThinkingLevel } from '../../../shared/chat/chat.js'
import { computed, ref, watch } from 'vue'
import { clampThinkingLevel, isChatThinkingLevel } from '../../../shared/chat/chat.js'
import { modelValueOf, parseModelValue } from '../../../shared/chat/chat.js'
import { chatModelOptions } from '../../composables/chat/catalog.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'

const props = defineProps<{
  modelValue: ChatModelRef | null | undefined
}>()

const emit = defineEmits<{
  'update:modelValue': [value: ChatModelRef]
}>()

const { t } = useI18n()

const chat = useChatSessionContext()
const {
  chat: activeChat,
  effort: chatEffort,
  effortLevels: chatEffortLevels,
  effortLabels: chatEffortLabels,
} = chat

const current = computed(() => modelValueOf(props.modelValue) || null)

const effortLabel = (level: ChatThinkingLevel) => chatEffortLabels.value[level] ?? level

const effortOptions = computed(() =>
  chatEffortLevels.value.map((level) => ({ label: effortLabel(level), value: level })),
)
const effectiveEffort = computed<ChatThinkingLevel>(() =>
  clampThinkingLevel(chatEffort.value, chatEffortLevels.value),
)
const effectiveEffortLabel = computed(() => effortLabel(effectiveEffort.value))

// The slider is driven controlled (`model-value`, not `default-value`): its inner value only
// initializes from `default-value` on mount, so a model switch that re-mounts it between the model
// write and the effort write would freeze the thumb on the old level. The drag value rides on top
// while the pointer is down.
const draggedEffort = ref<ChatThinkingLevel | null>(null)

const setDraggedEffort = (value: string | number) => {
  draggedEffort.value = isChatThinkingLevel(value) ? value : null
}

// Once the committed level moves, a leftover drag value would outvote it
watch(effectiveEffort, () => {
  draggedEffort.value = null
})

const effortSliderKey = computed(
  () => `${activeChat.value?.session.id}:${modelValueOf(props.modelValue)}`,
)

const effortColors: Record<ChatThinkingLevel, string> = {
  off: 'var(--color-gray-700)',
  minimal: 'var(--color-green-600)',
  low: 'var(--color-teal-700)',
  medium: 'var(--color-blue-700)',
  high: 'var(--color-amber-700)',
  xhigh: 'var(--color-red-800)',
  max: 'linear-gradient(90deg, var(--color-blue-600), var(--color-amber-700), var(--color-red-800))',
}
const effortSliderColors = computed(() =>
  Object.fromEntries(chatEffortLevels.value.map((level, index) => [index, effortColors[level]])),
)

const changeEffort = (value: string | number) => {
  if (isChatThinkingLevel(value)) {
    void chat.setEffort(value)
  }
}

const change = (value: unknown) => {
  const model = parseModelValue(value)

  if (model) {
    emit('update:modelValue', model)
  }
}
</script>

<template>
  <PSelect
    variant="ghost"
    :suffix-icon="false"
    position="top-end"
    class="chat-model-select"
    :model-value="current"
    :options="chatModelOptions"
    :fill-trigger-width="false"
    :placeholder="t('chat.model')"
    @update:model-value="change"
  >
    <template #prefix>
      <ITablerCodeAi class="size-3.5" />
    </template>

    <template #suffix>
      <span
        v-if="chatEffortLevels.length"
        class="flex items-center gap-1 text-foreground-secondary capitalize"
      >
        {{ effectiveEffortLabel }}
      </span>
    </template>

    <template v-if="chatEffortLevels.length" #footer>
      <div class="px-1 pb-1.5">
        <div class="text-xs mbe-1.5 text-foreground-secondary">
          {{ t('chat.effort.label') }}
        </div>

        <PEffortSlider
          :key="effortSliderKey"
          class="capitalize"
          :colors="effortSliderColors"
          :options="effortOptions"
          :particles="(draggedEffort ?? effectiveEffort) === 'max'"
          :model-value="draggedEffort ?? effectiveEffort"
          @update:model-value="setDraggedEffort"
          @change="changeEffort"
        />
      </div>
    </template>
  </PSelect>
</template>
