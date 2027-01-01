<script setup lang="ts">
import type { AnchorItem, VirtualListScrollSource } from 'pxd'

defineProps<{
  data: AnchorItem[]
  source: VirtualListScrollSource | null
}>()
</script>

<template>
  <div
    class="absolute start-0 top-1/2 -translate-y-1/2 z-1 shrink-0 hidden! sm:flex! ms-1 max-h-full items-center"
  >
    <PTooltip max-width="220" position="right" trigger-selector="[data-toc-rail-item]" desktop-only>
      <PAnchor
        v-show="data.length"
        :data="data"
        :offset="48"
        :source="source"
        scroll-behavior="instant"
        :scroll-active-into-view="false"
        class="chat-toc-rail max-h-full min-h-0 w-max overflow-y-auto scrollbar-none"
        :aria-label="$t('chat.tocLabel')"
      >
        <template #item="{ item, active, select }">
          <div
            data-toc-rail-item
            class="w-5 py-0.75 group"
            :data-label="item.label"
            @click="select"
          >
            <button
              type="button"
              class="relative flex items-center h-1 rounded-full transition-[width,background-color] motion-reduced:transition-none outline-none self-focus-ring"
              :class="
                active
                  ? 'w-5 bg-primary'
                  : 'w-3 bg-gray-300 group-hover:w-4 group-hover:bg-gray-700'
              "
              :aria-label="item.label"
              :aria-current="active ? 'location' : undefined"
            />
          </div>
        </template>
      </PAnchor>

      <template #content="{ activeTrigger }">
        {{
          Array.from(activeTrigger?.dataset.label ?? '')
            .slice(0, 25)
            .join('')
        }}
      </template>
    </PTooltip>
  </div>
</template>
