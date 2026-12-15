<script setup lang="ts">
import InfoHint from '../common/InfoHint.vue'

defineProps<{
  hint?: string
  title: string
}>()
</script>

<template>
  <section class="min-w-0">
    <div class="sticky settings-header top-0 z-1 pbe-4 space-y-4 bg-background-100">
      <div class="flex min-h-8 flex-wrap items-center justify-between gap-4">
        <div class="min-w-0 flex-1 flex items-center gap-2">
          <h2 class="text-base font-medium text-foreground">{{ title }}</h2>

          <InfoHint v-if="hint" :label="title" :text="hint" />
        </div>

        <div class="shrink-0 flex items-center gap-1.5">
          <slot name="actions" />
        </div>
      </div>

      <slot name="search" />
    </div>

    <div class="space-y-4">
      <slot />
    </div>
  </section>
</template>

<style>
.settings-header::before {
  content: '';
  position: absolute;
  top: -50%;
  left: 0;
  right: 0;
  height: 100%;
  background-color: inherit;
  z-index: -1;
}
</style>
