<script setup lang="ts">
defineProps<{
  title: string
  description: string
  confirmLabel: string
  cancelLabel: string
  busy?: boolean
  error?: string
}>()

const open = defineModel<boolean>({ required: true })

const emit = defineEmits<{ confirm: [] }>()
</script>

<template>
  <PModal v-model="open" :title="title" width="28rem" closeable :close-on-click-overlay="!busy">
    <p class="text-sm text-foreground">{{ description }}</p>

    <PNote v-if="error" variant="error" class="mt-3">{{ error }}</PNote>

    <template #footer>
      <PButton :disabled="busy" @click="open = false">{{ cancelLabel }}</PButton>

      <PButton variant="error" :loading="busy" @click="emit('confirm')">
        {{ confirmLabel }}
      </PButton>
    </template>
  </PModal>
</template>
