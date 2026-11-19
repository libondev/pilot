<script setup lang="ts">
import CodeBlock from 'pxd/components/code-block'
import { computed } from 'vue'
import { nodeText, type MarkdownNode } from './node.js'

const props = defineProps<{ __node?: MarkdownNode }>()

const code = computed(() => (props.__node ? nodeText(props.__node) : ''))

const language = computed(() => {
  const value = props.__node?.[1]?.language
  return typeof value === 'string' ? value : undefined
})
</script>

<template>
  <CodeBlock class="my-2" copy-btn="hover" :content="code" :language="language" />
</template>
