<script setup lang="ts">
import { Markdown } from '@comark/vue'
import PCodeBlock from 'pxd/components/code-block'
import { defineComponent, h, onUnmounted, ref, watch } from 'vue'

const props = defineProps<{ value: string; streaming?: boolean }>()

type MarkdownNode = [string, Record<string, unknown>, ...unknown[]]

const nodeText = (node: unknown): string =>
  typeof node === 'string' ? node : Array.isArray(node) ? node.slice(2).map(nodeText).join('') : ''

const ProsePre = defineComponent({
  name: 'ProsePre',
  props: { __node: { type: Array, default: () => [] } },
  setup: (fence) => () => {
    const [, attrs] = fence.__node as MarkdownNode

    return h(PCodeBlock, {
      copyBtn: 'hidden',
      code: nodeText(fence.__node),
      language: typeof attrs?.language === 'string' ? attrs.language : undefined,
    })
  },
})

const components = { pre: ProsePre }

// Deltas arrive per token and comark serialises its parses, so parsing every delta would queue work
// faster than it drains and leave the visible text behind the stream. One parse per frame instead.
const shown = ref(props.value)
let frame = 0

watch(
  () => props.value,
  () => {
    if (frame) {
      return
    }

    frame = requestAnimationFrame(() => {
      frame = 0
      shown.value = props.value
    })
  },
)

onUnmounted(() => {
  if (frame) {
    cancelAnimationFrame(frame)
  }
})
</script>

<template>
  <div class="chat-markdown markdown-body prose">
    <Suspense>
      <Markdown :value="shown" :streaming="streaming" :components="components" />

      <template #fallback>
        <span v-if="streaming" class="whitespace-pre-wrap">{{ shown }}</span>
      </template>
    </Suspense>
  </div>
</template>

<style lang="postcss">
.chat-markdown.markdown-body {
  background: transparent;
  font-family: inherit;
  font-size: inherit;
}

.chat-markdown .comark-content {
  white-space: normal;
  word-break: normal;
  overflow-wrap: break-word;
}

.prose {
  line-height: 1.75;

  strong {
    font-weight: 500;
  }

  code:not(pre code) {
    padding: 2px 4px;
    background: var(--color-gray-100);
    border: 1px solid var(--color-border);
    border-radius: 4px;
  }

  pre {
    line-height: 1.25;
  }

  ul,
  ol {
    margin-block: 10px;
    padding-inline-start: 22px;
    list-style-position: outside;
  }

  ul {
    list-style-type: disc;
  }

  ol {
    list-style-type: decimal;
  }

  li::marker {
    color: var(--color-gray-600);
  }

  table {
    margin-block: 10px;
    border: 1px solid var(--color-border);

    th {
      font-weight: 500;
      background-color: var(--color-gray-alpha-100);
    }

    th,
    td {
      padding: 10px;
    }

    th,
    :not(tr:last-child) td {
      border-bottom: 1px solid var(--color-border);
    }

    th + th,
    td + td {
      border-left: 1px solid var(--color-border);
    }
  }
}
</style>
