<script setup lang="ts">
import { computed } from 'vue'
import ITablerInfoCircle from '~icons/tabler/info-circle'

// An icon that explains something on demand, so the screen stays free of always-on help text.
// The button keeps the explanation reachable by keyboard and screen readers.
const props = defineProps<{
  label: string
  text: string
}>()

const description = computed(() => `${props.label}: ${props.text}`)
</script>

<template>
  <PTooltip :content="text" max-width="300" position="bottom" class="inline-flex shrink-0">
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
