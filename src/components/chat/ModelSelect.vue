<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import { chatModelOptions, modelValueOf, parseModelValue } from '../../composables/use-chat.js'

const props = defineProps<{
  modelValue: ChatModelRef | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: ChatModelRef]
}>()

const { t } = useI18n()

const current = computed(() => modelValueOf(props.modelValue) || null)

const change = (value: unknown) => {
  const model = parseModelValue(value)

  if (model) {
    emit('update:modelValue', model)
  }
}
</script>

<template>
  <PSelect
    class="w-max text-gray-900"
    variant="ghost"
    :suffix-icon="false"
    position="top-start"
    :model-value="current"
    :options="chatModelOptions"
    :placeholder="t('chat.model')"
    @update:model-value="change"
  >
    <template #prefix>
      <ITablerCodeAi class="size-3.5" />
    </template>
  </PSelect>
</template>
