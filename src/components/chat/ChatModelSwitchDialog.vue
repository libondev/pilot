<script setup lang="ts">
import type { ChatModelRef } from '../../../shared/chat/chat.js'
import { computed, shallowRef, watch } from 'vue'
import { modelValueOf } from '../../../shared/chat/chat.js'

const props = defineProps<{
  /** The model the user picked; `null` keeps the dialog closed. */
  target: ChatModelRef | null
  /** Stored messages the switch would put behind a cache rebuild. */
  messageCount: number
}>()

const emit = defineEmits<{ close: []; confirm: [dontAsk: boolean] }>()

const open = computed(() => props.target !== null)
const modelLabel = computed(() => modelValueOf(props.target))

const dontAsk = shallowRef(false)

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
    :heading="$t('chat.modelSwitch.title')"
    :subtitle="$t('chat.modelSwitch.description', { count: messageCount, model: modelLabel })"
    @update:model-value="emit('close')"
  >
    <template #footer>
      <PSwitch
        :model-value="dontAsk"
        :aria-label="$t('chat.modelSwitch.dontAsk')"
        :active-label="$t('chat.modelSwitch.dontAsk')"
        @change="setDontAsk"
      />

      <div class="flex items-center gap-2">
        <PButton @click="emit('close')">{{ $t('chat.modelSwitch.cancel') }}</PButton>
        <PButton variant="primary" @click="emit('confirm', dontAsk)">
          {{ $t('chat.modelSwitch.confirm') }}
        </PButton>
      </div>
    </template>
  </PModal>
</template>
