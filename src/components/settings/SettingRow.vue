<script setup lang="ts">
import { useId } from 'vue'

defineProps<{
  label: string
  labelSuffix?: string
  description?: string
}>()

const labelId = useId()
</script>

<template>
  <div class="space-y-1 p-3" role="group" :aria-labelledby="labelId">
    <div class="flex flex-col gap-2 md:flex-row md:items-start md:justify-between md:gap-3">
      <div class="min-w-0">
        <span :id="labelId" class="block text-sm text-foreground">
          {{ label }}

          <span v-if="labelSuffix" class="font-mono text-xs text-foreground-secondary">
            {{ labelSuffix }}
          </span>
        </span>

        <p v-if="description" class="text-xs mt-0.5 text-foreground-secondary">{{ description }}</p>
      </div>

      <div class="min-w-0 md:shrink-0">
        <slot :labelId="labelId" />
      </div>
    </div>

    <slot name="note" />
  </div>
</template>
