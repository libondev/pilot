<script setup lang="ts">
defineProps<{
  error: unknown
}>()

const emit = defineEmits<{
  retry: []
}>()
</script>

<template>
  <PAlert variant="error">
    <div class="flex items-center justify-between gap-2">
      <span class="text-sm">{{ $t('common.loadFailed') }}</span>

      <PButton size="xs" @click="emit('retry')">
        {{ $t('common.retry') }}
      </PButton>
    </div>
  </PAlert>
</template>
