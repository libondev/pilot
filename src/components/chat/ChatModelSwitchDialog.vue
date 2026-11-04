<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  /** The model the user picked; null keeps the dialog closed. */
  target: ChatModelRef | null
  /** How many stored messages the switch would put behind a cache rebuild. */
  messageCount: number
}>()

const emit = defineEmits<{ close: []; confirm: [dontAsk: boolean] }>()

const { t } = useI18n()

const open = computed(() => props.target !== null)
const modelLabel = computed(() =>
  props.target ? `${props.target.providerId}/${props.target.modelId}` : '',
)

const dontAsk = ref(false)

watch(
  () => props.target,
  (value) => {
    if (value) {
      dontAsk.value = false
    }
  },
)

const setDontAsk = (value: unknown) => {
  dontAsk.value = value === true
}
</script>

<template>
  <PModal
    width="460px"
    :model-value="open"
    :title="t('chat.modelSwitch.title')"
    :subtitle="t('chat.modelSwitch.description', { count: messageCount, model: modelLabel })"
    @update:model-value="emit('close')"
  >
    <template #footer>
      <PToggle
        :model-value="dontAsk"
        :aria-label="t('chat.modelSwitch.dontAsk')"
        :active-label="t('chat.modelSwitch.dontAsk')"
        @change="setDontAsk"
      />

      <div class="flex items-center gap-2">
        <PButton @click="emit('close')">{{ t('chat.modelSwitch.cancel') }}</PButton>
        <PButton variant="primary" @click="emit('confirm', dontAsk)">
          {{ t('chat.modelSwitch.confirm') }}
        </PButton>
      </div>
    </template>
  </PModal>
</template>
