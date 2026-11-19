<script setup lang="ts">
import { Markdown } from '@comark/vue'
import { computed } from 'vue'
import { useThrottleMarkdownRender } from '../../composables/use-throttle-markdown-render.js'
import { provideMarkdownStreaming } from '../../contexts/markdown.js'
import { markdownComponents, markdownPlugins } from './markdown/index.js'

const props = defineProps<{ value: string; streaming?: boolean; compact?: boolean }>()

provideMarkdownStreaming(computed(() => props.streaming === true))

const shown = useThrottleMarkdownRender(
  () => props.value,
  () => props.streaming === true,
)
</script>

<template>
  <div
    class="chat-markdown markdown-body prose leading-relaxed not-first:mbs-1 not-last:mbe-1"
    :class="{ 'chat-markdown--compact': compact }"
  >
    <Suspense>
      <Markdown
        :value="shown"
        :streaming="streaming"
        :components="markdownComponents"
        :plugins="markdownPlugins"
      />

      <template #fallback>
        <span v-if="streaming" class="whitespace-pre-wrap">{{ shown }}</span>
      </template>
    </Suspense>
  </div>
</template>

<style lang="postcss">
.chat-markdown .comark-content {
  white-space: normal;
  word-break: normal;
  margin-trim: block;
  overflow-wrap: break-word;
}

/* A thinking trace goes through the same stack, at the size of the trace it sits in */
.chat-markdown--compact {
  line-height: 1.6;

  &.prose :is(h1, h2, h3, h4, h5, h6) {
    font-size: 1em;
    font-weight: 500;
    margin-block: 0.75em 0;
  }

  &.prose p:not(:first-child) {
    margin-block-start: 0.5em;
  }

  &.prose :is(ul, ol) {
    margin-block: 0.375rem;
  }

  &.prose pre {
    font-size: 0.75rem;
  }
}

.prose {
  b,
  strong {
    font-weight: 500;
  }

  h1,
  h2,
  h3,
  h4,
  h5,
  h6 {
    font-weight: 600;
  }

  h1,
  h2,
  h3,
  h4,
  h5,
  h6 {
    margin-block: 1em 0;
  }

  p:not(:first-child) {
    margin-block-start: 0.75em;
  }

  h1 {
    font-size: 1.25rem;
  }

  h2 {
    font-size: 1.125rem;
  }

  h3 {
    font-size: 1.125rem;
  }

  h4 {
    font-size: 1.1rem;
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
    line-height: 150%;
    font-weight: 400;
    margin-inline-start: 0.125rem;
    background: var(--color-gray-100);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    font-size: 0.8125em;
  }

  blockquote {
    margin-trim: block;
    margin-block: 0.5em;
    padding-block: 0.25em;
    padding-inline-start: 0.75rem;
    border-inline-start: 0.1875rem solid var(--color-gray-300);
    color: var(--color-gray-900);
  }

  pre {
    line-height: 1.25;
  }

  ul,
  ol {
    margin-block: 0.5rem;
    padding-inline-start: 1.5rem;
    list-style-position: outside;
  }

  ul {
    list-style-type: disc;
  }

  ol {
    list-style-type: decimal;
  }

  li::marker {
    color: var(--color-gray-700);
  }

  table {
    margin-block: 0.5em;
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
