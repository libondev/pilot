<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  messageId: string
  text: string
}>()

const lines = computed(() =>
  props.text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean),
)

const summary = computed(() => lines.value[0] ?? props.text.trim())
</script>

<template>
  <PBubble
    :data-message-id="messageId"
    data-wakeup-message
    role="assistant"
    class="ps-0"
    variant="secondary"
    :text="summary"
    :title="text"
  />
</template>
