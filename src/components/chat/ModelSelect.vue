<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat.js'
import { computed } from 'vue'
import { chatModelOptions, parseModelValue } from '../../composables/use-chat.js'

defineOptions({
  name: 'ModelSelect',
})

const props = defineProps<{
  modelValue: ChatModelRef | null
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: ChatModelRef]
}>()

const { t } = useI18n()

const current = computed(() =>
  props.modelValue ? JSON.stringify([props.modelValue.providerId, props.modelValue.modelId]) : null,
)

const change = (value: unknown) => {
  const model = parseModelValue(value)

  if (model) {
    emit('update:modelValue', model)
  }
}
</script>

<template>
  <PSelect
    class="w-full"
    :model-value="current"
    :options="chatModelOptions"
    :disabled="disabled"
    :placeholder="t('chat.model')"
    @update:model-value="change"
  />
</template>
