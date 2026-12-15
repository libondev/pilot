<script setup lang="ts">
import type { ChatSession } from '../../composables/chat/session.js'
import { shallowRef } from 'vue'

/** The rebuild happens on the next send, which is why the caller guards against a reply in flight. */
const props = defineProps<{ open: boolean; session: ChatSession }>()

const emit = defineEmits<{ close: [] }>()

const refreshing = shallowRef(false)

const apply = async () => {
  if (refreshing.value) {
    return
  }

  refreshing.value = true

  try {
    await props.session.refreshContext()
    emit('close')
  } finally {
    refreshing.value = false
  }
}
</script>

<template>
  <PModal
    width="440px"
    :model-value="open"
    :heading="$t('chat.refreshContext.title')"
    :subtitle="$t('chat.refreshContext.description')"
    @update:model-value="emit('close')"
  >
    <template #footer>
      <PButton :disabled="refreshing" @click="emit('close')">
        {{ $t('chat.refreshContext.cancel') }}
      </PButton>

      <PButton variant="primary" :disabled="refreshing" @click="apply">
        {{ $t('chat.refreshContext.confirm') }}
      </PButton>
    </template>
  </PModal>
</template>
