<script setup lang="ts">
import InfoHint from '../common/InfoHint.vue'

defineProps<{
  title: string
  // Optional explanation of how the whole section behaves; shown on demand only.
  hint?: string
}>()
</script>

<template>
  <section class="space-y-4 min-w-0">
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div class="min-w-0 flex-1 flex items-center gap-2">
        <h2 class="text-base font-medium text-foreground">{{ title }}</h2>

        <InfoHint v-if="hint" :label="title" :text="hint" />
      </div>

      <div class="shrink-0 flex items-center gap-1.5">
        <slot name="actions" />
      </div>
    </div>

    <slot />
  </section>
</template>
