<script setup lang="ts">
import type { TocItem, VirtualListScrollSource } from 'pxd'

/**
 * The conversation's outline as a Minimal Rail over PToc's data mode: one thin bar per question
 * the user asked, its label revealed on hover. `data` and `source` drive the outline, the
 * highlight and the jump through the virtualized list's cached offsets — no DOM scanning, which
 * a virtual list cannot offer anyway. PToc also owns keeping the active row inside the rail's
 * own viewport.
 */
defineProps<{
  data: TocItem[]
  source: VirtualListScrollSource | null
}>()
</script>

<template>
  <PToc
    :data="data"
    :source="source"
    class="absolute flex flex-col gap-2 left-0 px-1 top-1/2 -translate-y-1/2 max-h-full overflow-y-auto w-max"
    :aria-label="$t('chat.tocLabel')"
  >
    <template #item="{ item, active, select }">
      <PTooltip class="my-1 flex">
        <button
          type="button"
          class="group block relative flex w-6 items-center rounded-sm outline-none self-focus-ring"
          :aria-label="item.label"
          :aria-current="active ? 'location' : undefined"
          @click="select"
        >
          <span
            class="h-1 rounded-full motion-safe:transition-all motion-safe:duration-150"
            :class="
              active ? 'w-6 bg-primary' : 'w-4 bg-gray-300 group-hover:w-4 group-hover:bg-gray-700'
            "
          />
        </button>

        <template #content>
          <div class="max-w-72 text-xs line-clamp-3 whitespace-normal">{{ item.label }}</div>
        </template>
      </PTooltip>
    </template>
  </PToc>
</template>
