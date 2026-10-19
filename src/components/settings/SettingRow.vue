<script setup lang="ts">
import { useId } from 'vue'

defineOptions({
  name: 'SettingRow',
})

defineProps<{
  label: string
  description?: string
}>()

// The row is a labelled group, and the control can reuse the same id for its accessible name.
const labelId = useId()
</script>

<template>
  <div class="space-y-1" role="group" :aria-labelledby="labelId">
    <div class="flex items-center justify-between gap-3">
      <span :id="labelId" class="text-sm text-foreground">{{ label }}</span>

      <slot :labelId="labelId" />
    </div>

    <p v-if="description" class="text-xs text-foreground-secondary">{{ description }}</p>

    <slot name="note" />
  </div>
</template>
