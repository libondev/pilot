<script setup lang="ts">
import { useId } from 'vue'

defineProps<{
  label: string
  labelSuffix?: string
  description?: string
  labelClass?: string
}>()

const labelId = useId()
</script>

<template>
  <div class="p-3" role="group" :aria-labelledby="labelId">
    <div class="flex not-last:mbe-1 flex-col gap-3 md:flex-row md:items-start md:justify-between">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <span :id="labelId" class="text-sm text-foreground" :class="labelClass">
            {{ label }}
          </span>
          <span v-if="labelSuffix" class="font-mono font-normal text-xs text-foreground-secondary">
            {{ labelSuffix }}
          </span>

          <slot name="badge" />
        </div>

        <p v-if="description" class="text-xs mbs-0.5 text-foreground-secondary">
          {{ description }}
        </p>
      </div>

      <div class="min-w-0 md:shrink-0 flex items-center gap-1">
        <slot :labelId="labelId" />
      </div>
    </div>

    <slot name="note" />
  </div>
</template>
