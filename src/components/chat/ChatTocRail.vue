<script setup lang="ts">
import type { TocItem, VirtualListScrollSource } from 'pxd'

defineProps<{
  data: TocItem[]
  source: VirtualListScrollSource | null
}>()
</script>

<template>
  <PTooltip position="right" trigger-selector="[data-toc-rail-item]" max-width="220">
    <PToc
      :data="data"
      :offset="48"
      :source="source"
      scroll-behavior="instant"
      class="chat-toc-rail absolute flex flex-col backdrop-blur-sm rounded-r-lg gap-2 left-1 z-10 top-1/2 -translate-y-1/2 max-h-full w-max"
      :aria-label="$t('chat.tocLabel')"
    >
      <template #item="{ item, active, select }">
        <div data-toc-rail-item class="py-1 w-5 group" :data-label="item.label" @click="select">
          <button
            type="button"
            class="relative flex items-center rounded-sm h-1 rounded-full motion-safe:transition-all outline-none self-focus-ring"
            :class="
              active ? 'w-5 bg-primary' : 'w-3 bg-gray-300 group-hover:w-4 group-hover:bg-gray-700'
            "
            :aria-label="item.label"
            :aria-current="active ? 'location' : undefined"
          />
        </div>
      </template>
    </PToc>

    <template #content="{ activeTrigger }">
      {{ activeTrigger?.dataset.label }}
    </template>
  </PTooltip>
</template>
