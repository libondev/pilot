<script setup lang="ts">
import { useId } from 'vue'

defineProps<{
  label: string
  description?: string
}>()

// The row is a labelled group, and the control can reuse the same id for its accessible name.
const labelId = useId()
</script>

<template>
  <div class="space-y-1 p-3" role="group" :aria-labelledby="labelId">
    <div class="flex flex-col gap-2 md:flex-row md:items-start md:justify-between md:gap-3">
      <div class="min-w-0">
        <span :id="labelId" class="block text-sm text-foreground">{{ label }}</span>

        <p v-if="description || $slots.description" class="text-xs text-foreground-secondary">
          <slot name="description">{{ description }}</slot>
        </p>
      </div>

      <div class="min-w-0 md:shrink-0">
        <slot :labelId="labelId" />
      </div>
    </div>

    <slot name="note" />
  </div>
</template>
