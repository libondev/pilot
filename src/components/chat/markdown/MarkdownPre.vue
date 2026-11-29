<script setup lang="ts">
import CodeBlock from 'pxd/components/code-block'
import { computed } from 'vue'
import { useMarkdownStreaming } from '../../../contexts/markdown.js'
import { nodeText, type MarkdownNode } from './node.js'

const props = defineProps<{ __node?: MarkdownNode; language?: string }>()

const streaming = useMarkdownStreaming()
const code = computed(() => (props.__node ? nodeText(props.__node) : ''))

const language = computed(() => {
  const value = props.language ?? props.__node?.[1]?.language
  return typeof value === 'string' ? value : undefined
})

const highlightLanguage = computed(() => (streaming.value ? undefined : language.value))
</script>

<template>
  <CodeBlock class="my-2" copy-btn="hover" :content="code" :language="highlightLanguage" />
</template>
