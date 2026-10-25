<script setup lang="ts">
import type { TocItem, VirtualListScrollSource } from 'pxd'

defineProps<{
  data: TocItem[]
  source: VirtualListScrollSource | null
}>()
</script>

<template>
  <PToc
    :data="data"
    :source="source"
    scroll-behavior="instant"
    class="absolute flex flex-col gap-2 left-0 px-1 z-10 top-1/2 -translate-y-1/2 max-h-full w-max"
    :aria-label="$t('chat.tocLabel')"
  >
    <template #item="{ item, active, select }">
      <PTooltip class="mt-2" position="right">
        <button
          type="button"
          class="group block relative flex items-center rounded-sm h-1 rounded-full motion-safe:transition-all outline-none self-focus-ring"
          :class="
            active ? 'w-6 bg-primary' : 'w-4 bg-gray-300 group-hover:w-4 group-hover:bg-gray-700'
          "
          :aria-label="item.label"
          :aria-current="active ? 'location' : undefined"
          @click="select"
        />

        <template #content>
          <div class="max-w-72 text-xs line-clamp-3 whitespace-normal">{{ item.label }}</div>
        </template>
      </PTooltip>
    </template>
  </PToc>
</template>
