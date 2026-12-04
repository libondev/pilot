<script setup lang="ts">
import { computed } from 'vue'

/** The target draft is written over only after the user asks for it. */
const props = defineProps<{
  /** The workspace whose stored draft would be replaced; `null` keeps the dialog closed. */
  target: { name: string } | null
}>()

const emit = defineEmits<{ close: []; confirm: [] }>()

const open = computed(() => props.target !== null)
const name = computed(() => props.target?.name ?? '')
</script>

<template>
  <PModal
    width="440px"
    :model-value="open"
    :heading="$t('chat.workspaceSwitch.replaceTitle')"
    :subtitle="$t('chat.workspaceSwitch.replaceDescription', { name })"
    initial-focus
    @update:model-value="emit('close')"
  >
    <template #footer>
      <PButton @click="emit('close')">{{ $t('chat.cancel') }}</PButton>

      <PButton variant="error" @click="emit('confirm')">
        {{ $t('chat.workspaceSwitch.replaceAction') }}
      </PButton>
    </template>
  </PModal>
</template>
