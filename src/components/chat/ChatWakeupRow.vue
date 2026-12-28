<script setup lang="ts">
import { computed } from 'vue'
import ITablerBolt from '~icons/tabler/bolt'

const props = defineProps<{
  messageId: string
  text: string
  time?: string
}>()

const lines = computed(() =>
  props.text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean),
)

const summary = computed(() => lines.value[0] ?? props.text.trim())
const extraCount = computed(() => Math.max(0, lines.value.length - 1))
</script>

<template>
  <div
    :data-message-id="messageId"
    data-wakeup-message
    class="flex items-center gap-2 py-1.5 text-xs text-foreground-secondary"
  >
    <div class="flex-1 border-t" />

    <div
      :title="text"
      class="flex max-w-[85%] min-w-0 items-center gap-1.5 rounded-full border bg-background-100 px-2.5 py-0.5"
    >
      <ITablerBolt aria-hidden="true" class="size-3.5 shrink-0 text-foreground-secondary" />
      <span class="min-w-0 truncate">{{ summary }}</span>
      <span v-if="extraCount > 0" class="shrink-0 tabular-nums">+{{ extraCount }}</span>
      <span v-if="time" class="shrink-0 tabular-nums opacity-75">· {{ time }}</span>
    </div>

    <div class="flex-1 border-t" />
  </div>
</template>
