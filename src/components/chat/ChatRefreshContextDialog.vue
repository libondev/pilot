<script setup lang="ts">
import { ref } from 'vue'
import { useChatSessionContext } from '../../contexts/chat-session.js'

/**
 * Confirms dropping the frozen prompt and tool list. The rebuild itself only happens on the next
 * send — that is also why this must not run while a reply is in flight, which the caller guards.
 */
defineProps<{ open: boolean }>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const chat = useChatSessionContext()

const refreshing = ref(false)

const apply = async () => {
  if (refreshing.value) {
    return
  }

  refreshing.value = true

  try {
    await chat.refreshContext()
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
    :title="t('chat.refreshContext.title')"
    :subtitle="t('chat.refreshContext.description')"
    @update:model-value="emit('close')"
  >
    <template #footer>
      <PButton :disabled="refreshing" @click="emit('close')">
        {{ t('chat.refreshContext.cancel') }}
      </PButton>

      <PButton variant="primary" :disabled="refreshing" @click="apply">
        {{ t('chat.refreshContext.confirm') }}
      </PButton>
    </template>
  </PModal>
</template>
