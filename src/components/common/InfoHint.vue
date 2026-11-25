<script setup lang="ts">
import { computed } from 'vue'
import ITablerInfoCircle from '~icons/tabler/info-circle'

// The tooltip carries the text; the button's aria-label is what keeps it reachable without a pointer.
// `data-agent-hidden` keeps the icon out of the agent snapshot.
const props = defineProps<{
  label: string
  text: string
}>()

const description = computed(() => `${props.label}: ${props.text}`)
</script>

<template>
  <PTooltip :content="text" max-width="300" position="bottom-start" class="inline-flex shrink-0">
    <button
      type="button"
      data-agent-hidden
      class="h-4 w-4 inline-flex items-center justify-center rounded-full text-foreground-secondary outline-none self-focus-ring hover:text-foreground"
      :aria-label="description"
    >
      <ITablerInfoCircle class="h-3.5 w-3.5" />
    </button>
  </PTooltip>
</template>
