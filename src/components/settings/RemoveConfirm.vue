<script setup lang="ts">
defineProps<{
  trigger: string
  heading: string
  description: string
  confirmText: string
  cancelText: string
  beforeConfirm?: () => boolean | void | Promise<boolean | void>
}>()

const emit = defineEmits<{ confirm: [] }>()
</script>

<template>
  <PPopconfirm
    class="w-full"
    :trigger-selector="trigger"
    :heading="heading"
    :description="description"
    :confirm-text="confirmText"
    :cancel-text="cancelText"
    :before-confirm="beforeConfirm"
    content-class="w-56"
    confirm-variant="error"
    position="bottom-end"
    @confirm="emit('confirm')"
  >
    <slot />
  </PPopconfirm>
</template>
