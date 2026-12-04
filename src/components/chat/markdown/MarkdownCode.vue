<script setup lang="ts">
import { computed } from 'vue'
import { inlineLinkHref } from './inline-link.js'
import MarkdownLink from './MarkdownLink.vue'
import { nodeText, type MarkdownNode } from './node.js'

const props = defineProps<{ __node?: MarkdownNode }>()

const text = computed(() => (props.__node ? nodeText(props.__node) : ''))
const href = computed(() => inlineLinkHref(text.value))
</script>

<template>
  <code>
    <MarkdownLink v-if="href" :href="href">{{ text }}</MarkdownLink>
    <template v-else>{{ text }}</template>
  </code>
</template>
