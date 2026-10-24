<script setup lang="ts">
import { ref, watch } from 'vue'

/**
 * The conversation's outline as a Minimal Rail (the PToc docs pattern): one thin bar per question
 * the user asked, its label revealed on hover, activation asking the page to scroll there. The
 * entries come from the session data rather than from a PToc scan, because the message list is
 * virtualized — questions outside the viewport have no DOM to scan.
 */
const props = defineProps<{
  items: readonly { id: string; label: string }[]
  activeId: string | null
}>()

const emit = defineEmits<{ select: [id: string] }>()

const navEl = ref<HTMLElement | null>(null)

// PToc's scrollActiveIntoView: the list scrolls just enough to keep the active row inside its own
// viewport, which the rail needs once a long conversation's questions overflow it.
watch(
  () => props.activeId,
  () => {
    const nav = navEl.value
    const index = props.items.findIndex((item) => item.id === props.activeId)

    if (!nav || index < 0) {
      return
    }

    const row = nav.children[index]

    if (!row) {
      return
    }

    const navRect = nav.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()

    if (rowRect.top < navRect.top) {
      nav.scrollTop -= navRect.top - rowRect.top
    } else if (rowRect.bottom > navRect.bottom) {
      nav.scrollTop += rowRect.bottom - navRect.bottom
    }
  },
  { flush: 'post' },
)
</script>

<template>
  <nav
    ref="navEl"
    class="shrink-0 absolute flex flex-col gap-2 left-0 px-1 top-1/2 -translate-y-1/2 max-h-full overflow-y-auto"
    :aria-label="$t('chat.tocLabel')"
  >
    <PTooltip v-for="item in items" :key="item.id" position="right" class="flex">
      <button
        type="button"
        class="group block relative flex w-6 items-center rounded-sm outline-none self-focus-ring"
        :aria-label="item.label"
        :aria-current="item.id === activeId ? 'location' : undefined"
        @click="emit('select', item.id)"
      >
        <span
          class="h-1 rounded-full motion-safe:transition-all motion-safe:duration-150"
          :class="
            item.id === activeId
              ? 'w-6 bg-primary'
              : 'w-4 bg-gray-300 group-hover:w-4 group-hover:bg-gray-700'
          "
        />
      </button>

      <template #content>
        <div class="max-w-72 text-xs line-clamp-3 whitespace-normal">{{ item.label }}</div>
      </template>
    </PTooltip>
  </nav>
</template>
