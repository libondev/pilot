<script setup lang="ts">
import type { ChatModelRef, ChatThinkingLevel } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import { clampThinkingLevel, isChatThinkingLevel } from '../../../shared/chat/chat.js'
import {
  chatEffortLevels,
  chatModelOptions,
  modelValueOf,
  parseModelValue,
} from '../../composables/chat/catalog.js'
import { setChatEffort } from '../../composables/chat/conversations.js'
import { activeChat, chatEffort } from '../../composables/chat/state.js'

const props = defineProps<{
  modelValue: ChatModelRef | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: ChatModelRef]
}>()

const { t } = useI18n()

const current = computed(() => modelValueOf(props.modelValue) || null)

const effortOptions = computed(() =>
  chatEffortLevels.value.map((level) => ({ label: t(`chat.effort.${level}`), value: level })),
)
// A level the model no longer offers (a remembered tier the user curated away) must not show in
// the label or start the slider, so both read the clamped level; the session keeps its stored one.
const effectiveEffort = computed<ChatThinkingLevel>(() =>
  clampThinkingLevel(chatEffort.value, chatEffortLevels.value),
)
const effortLabel = computed(() => t(`chat.effort.${effectiveEffort.value}`))
// The slider holds the level it was given, so another chat's or model's level only shows after a
// remount.
const effortSliderKey = computed(
  () => `${activeChat.value?.session.id}:${modelValueOf(props.modelValue)}`,
)

// Colors follow the level, not the stop index, so a curated list keeps its meanings
const effortColors: Record<ChatThinkingLevel, string> = {
  off: 'var(--color-gray-500)',
  low: 'var(--color-blue-600)',
  medium: 'var(--color-amber-700)',
  high: 'var(--color-red-800)',
  max: 'linear-gradient(90deg, var(--color-blue-600), var(--color-amber-700), var(--color-red-800))',
}
const effortSliderColors = computed(() =>
  Object.fromEntries(chatEffortLevels.value.map((level, index) => [index, effortColors[level]])),
)

// The slider keeps the level it is showing; the stored one is only the starting point, and a save
// is what the request reads back.
const changeEffort = (value: string | number) => {
  if (isChatThinkingLevel(value)) {
    void setChatEffort(value)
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
    position="top-start"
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
        class="flex items-center gap-1 text-foreground-secondary"
      >
        {{ effortLabel }}
      </span>
    </template>

    <template v-if="chatEffortLevels.length" #footer>
      <div class="px-1 pb-1.5">
        <div class="text-xs mb-1.5 text-foreground-secondary">
          {{ t('chat.effort.label') }}
        </div>

        <PEffortSlider
          :key="effortSliderKey"
          :colors="effortSliderColors"
          :options="effortOptions"
          :default-value="effectiveEffort"
          @change="changeEffort"
        />
      </div>
    </template>
  </PSelect>
</template>
