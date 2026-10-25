<script setup lang="ts">
defineProps<{
  title: string
  description?: string
}>()
</script>

<template>
  <section class="space-y-4">
    <div class="flex items-start justify-between gap-4">
      <div class="min-w-0">
        <h2 class="text-base font-medium text-foreground">{{ title }}</h2>

        <p v-if="description" class="mt-1 text-xs text-foreground-secondary">
          {{ description }}
        </p>
      </div>

      <slot name="actions" />
    </div>

    <slot />
  </section>
</template>
