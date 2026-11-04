<script setup lang="ts">
defineProps<{
  error: unknown
}>()

const emit = defineEmits<{
  retry: []
}>()

const { t } = useI18n()
</script>

<template>
  <PNote variant="error">
    <div class="flex items-center justify-between gap-2">
      <span class="text-sm">{{ t('common.loadFailed') }}</span>

      <PButton size="xs" @click="emit('retry')">
        {{ t('common.retry') }}
      </PButton>
    </div>
  </PNote>
</template>
