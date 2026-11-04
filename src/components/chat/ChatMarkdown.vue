<script setup lang="ts">
import { Markdown } from '@comark/vue'
import CodeBlock from 'pxd/components/code-block'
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

    return h(CodeBlock, {
      class: 'my-2',
      copyBtn: 'hidden',
      code: nodeText(fence.__node),
      language: typeof attrs?.language === 'string' ? attrs.language : undefined,
    })
  },
})

const components = { pre: ProsePre }

const caret = { class: 'chat-caret' }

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
  <div class="chat-markdown markdown-body prose leading-relaxed">
    <Suspense>
      <Markdown :value="shown" :streaming="streaming" :caret="caret" :components="components" />

      <template #fallback>
        <span v-if="streaming" class="whitespace-pre-wrap">{{ shown }}</span>
      </template>
    </Suspense>
  </div>
</template>

<style lang="postcss">
.chat-caret {
  inline-size: 0.125rem;
  block-size: 1em;
  vertical-align: -0.125em;
  border-radius: 999px;
  background: linear-gradient(to top, transparent, var(--color-background-100)) !important;
  filter: blur(0.75px)
    drop-shadow(0 0 0.1875rem color-mix(in srgb, var(--color-background-100) 55%, transparent));
}

.chat-markdown .comark-content {
  white-space: normal;
  word-break: normal;
  overflow-wrap: break-word;
}

.prose {
  b,
  h1,
  h2,
  h3,
  h4,
  h5,
  h6,
  strong {
    font-weight: 500;
  }

  h1,
  h2,
  h3,
  h4,
  h5,
  h6 {
    margin-block-start: 0.5em;
    margin-block-end: 0.25em;
  }

  h1 {
    font-size: 1.5rem;
  }

  h2 {
    font-size: 1.25rem;
  }

  h3 {
    font-size: 1.125rem;
  }

  h4 {
    font-size: 1.05rem;
  }

  a {
    font-weight: 500;
    text-decoration: underline;
    color: var(--color-blue-900);
  }

  hr {
    margin-block: 0.5rem;
  }

  code:not(pre code) {
    display: inline-flex;
    align-items: center;
    padding: 0 0.25rem;
    line-height: 1rem;
    font-weight: 400;
    margin-inline-start: 0.125rem;
    background: var(--color-gray-100);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    font-size: 0.8125rem;
  }

  blockquote {
    padding-inline-start: 1rem;
    border-inline-start: 0.25rem solid var(--color-gray-300);
  }

  pre {
    line-height: 1.25;
  }

  ul,
  ol {
    margin-block: 0.25rem;
    padding-inline-start: 1.375rem;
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

  li {
    margin-block-end: 0.125rem;
  }

  table {
    margin-block: 0.75rem;
    border: 1px solid var(--color-border);

    th {
      font-weight: 500;
      background-color: var(--color-gray-alpha-100);
    }

    th,
    td {
      padding: 0.625rem;
    }

    th,
    :not(tr:last-child) td {
      border-block-end: 1px solid var(--color-border);
    }

    th + th,
    td + td {
      border-inline-start: 1px solid var(--color-border);
    }
  }

  .task-list-item > input {
    vertical-align: -0.125rem;
  }
}
</style>
