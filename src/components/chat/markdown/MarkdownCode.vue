<script setup lang="ts">
import { computed } from 'vue'
import { nodeText, type MarkdownNode } from './node.js'

const props = defineProps<{ __node?: MarkdownNode }>()

const text = computed(() => (props.__node ? nodeText(props.__node) : ''))
</script>

<template>
  <code>{{ text }}</code>
</template>
