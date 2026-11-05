<script setup lang="ts">
defineProps<{
  title: string
  description?: string
}>()
</script>

<template>
  <section class="space-y-4 min-w-0">
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div class="min-w-0 flex-1">
        <h2 class="text-base font-medium text-foreground">{{ title }}</h2>

        <p v-if="description" class="mbs-1 text-xs text-foreground-secondary">
          {{ description }}
        </p>
      </div>

      <div class="shrink-0 flex items-center gap-1.5">
        <slot name="actions" />
      </div>
    </div>

    <slot />
  </section>
</template>
