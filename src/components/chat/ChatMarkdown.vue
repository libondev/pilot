<script setup lang="ts">
import { Markdown } from '@comark/vue'
import { computed } from 'vue'
import { useThrottleMarkdownRender } from '../../composables/use-throttle-markdown-render.js'
import { provideMarkdownStreaming } from '../../contexts/markdown.js'
import { markdownComponents } from './markdown/index.js'
import { markdownPlugins } from './markdown/options.js'

const props = defineProps<{ value: string; streaming?: boolean; compact?: boolean }>()

provideMarkdownStreaming(computed(() => props.streaming === true))

const shown = useThrottleMarkdownRender(
  () => props.value,
  () => props.streaming === true,
)
</script>

<template>
  <Suspense>
    <Markdown
      class="chat-markdown markdown-body prose leading-[1.75] tracking-wide"
      :class="{ 'chat-markdown--compact': compact }"
      :value="shown"
      :streaming="streaming"
      :components="markdownComponents"
      :plugins="markdownPlugins"
    />

    <template #fallback>
      <span v-if="streaming" class="whitespace-pre-wrap">{{ shown }}</span>
    </template>
  </Suspense>
</template>

<style lang="postcss">
.chat-markdown--compact {
  line-height: 1.6;

  &.prose :is(h1, h2, h3, h4, h5, h6) {
    font-size: 1rem;
    font-weight: 500;
    margin-block: 1rem 0;
  }

  &.prose :is(ul, ol) {
    margin-block: 0.5rem;
  }

  &.prose pre {
    font-size: 0.75rem;
  }
}

.prose {
  white-space: normal;
  word-break: normal;
  overflow-wrap: break-word;

  a,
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
    margin-block: 1rem 0;
  }

  ul,
  ol,
  table,
  blockquote,
  p:not(:first-child) {
    margin-block: 0.5rem;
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
    text-decoration: underline;
    color: var(--color-blue-900);
  }

  hr {
    margin-block: 1.5rem;
  }

  code:not(pre code) {
    display: inline-flex;
    align-items: center;
    padding: 0 0.25rem;
    line-height: 150%;
    font-weight: 400;
    vertical-align: 1px;
    word-break: break-all;
    margin-inline-start: 0.125rem;
    background: var(--color-gray-100);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    font-size: 0.8571428571428571em;
  }

  blockquote {
    margin-trim: block;
    padding-block: 0.25rem;
    padding-inline-start: 0.75rem;
    border-inline-start: 0.1875rem solid var(--color-gray-300);
    color: var(--color-gray-900);
  }

  pre {
    line-height: 1.25;
  }

  ul,
  ol {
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
    border: 1px solid var(--color-border);

    th {
      min-width: 4rem;
      font-weight: 500;
      background-color: var(--color-gray-alpha-100);
    }

    th,
    td {
      padding: 0.5rem 0.625rem;
      /* The reply's `break-word` never enters a column's min-content width, so one long URL widens
       * its column past the container and the last column is clipped instead of wrapped. */
      overflow-wrap: anywhere;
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
