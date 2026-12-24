<script setup lang="ts">
import { Markdown } from '@comark/vue'
import { fade } from 'comark/effects'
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

const effects = [fade({ animation: 'fade', duration: 200 })]
</script>

<template>
  <Suspense>
    <Markdown
      class="chat-markdown"
      :class="{ 'chat-markdown--compact': compact }"
      :value="shown"
      :streaming="streaming"
      :effects="effects"
      :components="markdownComponents"
      :plugins="markdownPlugins"
    />

    <template #fallback>
      <span v-if="streaming" class="whitespace-pre-wrap">{{ shown }}</span>
    </template>
  </Suspense>
</template>

<style lang="postcss">
.chat-markdown.chat-markdown--compact {
  --typeset-size: 0.875rem;
  --typeset-leading: 1.6;
  --typeset-flow: 1em;
  color: var(--color-gray-900);
}

.chat-markdown {
  --typeset-font-body: var(--font-sans);
  --typeset-font-heading: var(--font-sans);
  --typeset-font-mono: var(--font-mono);
  --typeset-size: 0.9375rem;
  --typeset-leading: 1.75;
  --typeset-flow: 1.25em;

  font-family: var(--typeset-font-body);
  font-size: calc(var(--typeset-size) * 1.125);
  line-height: var(--typeset-leading);
  color: var(--color-foreground, currentColor);
  overflow-wrap: break-word;
  margin-trim: block-start;

  @media (min-width: 48rem), print {
    font-size: var(--typeset-size);
  }
}

.chat-markdown
  *:not(
    :where(
      .not-typeset,
      [data-not-typeset],
      .not-typeset *,
      [data-not-typeset] *,
      .chat-markdown [data-slot],
      .chat-markdown [data-slot] *,
      .pxd-code-block,
      .pxd-code-block *
    )
  ) {
  &:where(p) {
    margin-block-start: var(--typeset-flow);
    margin-block-end: 0;
  }

  &:where(h1, h2, h3, h4, h5, h6) {
    color: var(--color-foreground, currentColor);
    font-family: var(--typeset-font-heading);
    font-weight: 600;
    margin-block-end: 0;
  }

  &:where(h4, h5, h6) {
    line-height: 1.5;
  }

  &:where(h1) {
    font-size: 1.75em;
    line-height: 1.3;
    margin-block-start: var(--typeset-flow);
  }

  &:where(h2) {
    font-size: 1.25em;
    line-height: 1.4;
    margin-block-start: calc(var(--typeset-flow) * 1.4);
  }

  &:where(h3) {
    font-size: 1.125em;
    line-height: 1.45;
    margin-block-start: var(--typeset-flow);
  }

  &:where(h4) {
    font-size: 1em;
    margin-block-start: var(--typeset-flow);
  }

  &:where(h5) {
    font-size: 0.875em;
    margin-block-start: calc(var(--typeset-flow) / 0.875);
  }

  &:where(h6) {
    font-size: 0.8125em;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    margin-block-start: calc(var(--typeset-flow) / 0.8125);
  }

  &:where(h5, h6, del, s, dd, figcaption, caption, .footnotes, [data-footnotes]) {
    color: var(--color-foreground-secondary);
  }

  &:where([id]) {
    scroll-margin-block-start: var(--typeset-flow);
  }

  &:where(h1 + *, h2 + *, h3 + *, h4 + *, h5 + *, h6 + *) {
    margin-block-start: 1em;
  }

  &:where(
    ul,
    ol,
    details,
    dl,
    blockquote,
    hr + h1,
    hr + h2,
    hr + h3,
    hr + h4,
    math[display='block'],
    img,
    video,
    figure,
    table
  ) {
    margin-block-start: var(--typeset-flow);
    margin-block-end: 0;
  }

  &:where(:is(h1, h2, h3, h4) :is(code)) {
    font-size: 0.9em;
  }

  &:where(a) {
    color: var(--color-blue-900);
    font-weight: 500;
    text-decoration-line: underline;
    text-decoration-color: color-mix(in oklab, currentColor 30%, transparent);
  }

  &:where(a:hover) {
    text-decoration-color: currentColor;
  }

  &:where(a:focus-visible) {
    outline: 2px solid var(--color-ring, currentColor);
    outline-offset: 2px;
    border-radius: 0.125em;
  }

  &:where(:is(h1, h2, h3, h4, h5, h6) :is(a)) {
    font-weight: inherit;
  }

  &:where(strong, b) {
    font-weight: 600;
  }

  &:where(h5, h6, sup a, summary, kbd, dt, thead th, tbody th, tfoot th) {
    font-weight: 500;
  }

  &:where(mark) {
    background-color: color-mix(in oklab, oklch(0.86 0.17 95) 40%, transparent);
    color: inherit;
    padding: 0.05em 0.15em;
    border-radius: 0.2em;
  }

  &:where(abbr[title]) {
    text-decoration-line: underline;
    text-decoration-style: dotted;
    text-underline-offset: 0.2em;
    cursor: help;
  }

  &:where(del, s) {
    text-decoration-line: line-through;
  }

  &:where(sup, sub) {
    font-size: 0.75em;
    line-height: 0;
    position: relative;
    vertical-align: baseline;
  }

  &:where(sup) {
    top: -0.5em;
  }

  &:where(sub) {
    bottom: -0.25em;
  }

  &:where(sup a) {
    text-decoration-line: none;
  }

  &:where(ul) {
    list-style-type: disc;
  }

  &:where(ol) {
    list-style-type: decimal;
  }

  &:where(ul ul) {
    list-style-type: circle;
  }

  &:where(ul ul ul) {
    list-style-type: square;
  }

  &:where(ol[type='a' i]) {
    list-style-type: lower-alpha;
  }

  &:where(ol[type='i' i]) {
    list-style-type: lower-roman;
  }

  &:where(ol[type='A' s]) {
    list-style-type: upper-alpha;
  }

  &:where(ol[type='I' s]) {
    list-style-type: upper-roman;
  }

  &:where(ul, ol) {
    padding-inline-start: 1.5em;
  }

  &:where(li) {
    margin-block-start: 0.5em;
    padding-inline-start: 0.4em;
  }

  &:where(li > p, li > ul, li > ol, li > blockquote, li > table, li > figure) {
    margin-block-start: 0.5em;
  }

  &:where(ul > li, ol > li, summary)::marker {
    color: var(--color-foreground-secondary);
  }

  &:where(ul.contains-task-list) {
    list-style-type: none;
    padding-inline-start: 0.25em;
  }

  &:where(li.task-list-item > input[type='checkbox']) {
    margin-inline-end: 0.5em;
    vertical-align: -0.1em;
    accent-color: var(--color-primary, currentColor);
  }

  &:where(summary) {
    cursor: pointer;
  }

  &:where(kbd, :not(pre) > code) {
    font-size: 0.85em;
    border-radius: min(calc(var(--radius, 0.5em) * 0.6), 0.35em);
  }

  &:where(kbd) {
    font-family: inherit;
    border: 1px solid var(--color-border);
    border-block-end-width: 2px;
    padding: 0.0625em 0.35em;
  }

  &:where(dt) {
    margin-block-start: 1em;
  }

  &:where(dt + dt) {
    margin-block-start: 0.25em;
  }

  &:where(dd) {
    margin-block-start: 0.25em;
    margin-inline-start: 0;
    padding-inline-start: 1em;
  }

  &:where(:not(pre) > code, pre) {
    background-color: var(--color-muted, color-mix(in oklab, currentColor 8%, transparent));
    font-family: var(--typeset-font-mono);
  }

  &:where(:not(pre) > code) {
    font-weight: 400;
    vertical-align: 1px;
    padding: 0.125em 0.3em;
  }

  &:where(pre) {
    font-size: 0.875em;
    line-height: 1.5;
    tab-size: 2;
    direction: ltr;
    border-radius: var(--radius, 0.5em);
    padding: 0.75em 1em;
    overflow-x: auto;
    margin-block-start: calc(var(--typeset-flow) / 0.875);
    margin-block-end: 0;
  }

  &:where(pre code) {
    background-color: transparent;
    font-family: inherit;
    font-size: inherit;
    font-weight: inherit;
    padding: 0;
    border-radius: 0;
  }

  &:where(blockquote) {
    border-inline-start: 2px solid var(--color-border);
    padding-inline-start: 1em;
    margin-inline: 0;
  }

  &:where(hr) {
    border: 0;
    border-block-start: 1px solid var(--color-border);
    margin-block-start: calc(var(--typeset-flow) * 2.4);
    margin-block-end: 0;
  }

  &:where(.footnotes, [data-footnotes]) {
    margin-block-start: calc(var(--typeset-flow) * 2);
    border-block-start: 1px solid var(--color-border);
    padding-block-start: var(--typeset-flow);
    font-size: 0.875em;
  }

  &:where(math[display='block']) {
    overflow-x: auto;
    overflow-y: hidden;
    padding-block: 0.25em;
  }

  &:where(img, video) {
    border-radius: var(--radius, 0.5em);
    max-width: 100%;
    height: auto;
  }

  &:where(p img) {
    margin-block-start: 0;
  }

  &:where(figure) {
    margin-inline: 0;
  }

  &:where(figcaption, caption) {
    font-size: 0.875em;
    text-align: center;
    margin-block-start: calc(0.75em / 0.875);
  }

  &:where(caption) {
    caption-side: bottom;
  }

  &:where(table) {
    max-width: 100%;
    font-size: 1em;
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
    border-collapse: separate;
    border-spacing: 0;
    border-block-end: 1px solid var(--color-border);
  }

  &:where(.typeset-scroll) {
    overflow-x: auto;
    margin-block-start: var(--typeset-flow);
  }

  &:where(.typeset-scroll > *) {
    margin-block-start: 0;
  }

  &:where(.typeset-scroll table) {
    width: max-content;
    max-width: none;
  }

  &:where(thead th) {
    text-align: start;
    white-space: nowrap;
    padding: 0.65em 1em;
  }

  &:where(:is(tbody, tfoot) :is(td, th)) {
    padding: 0.75em 1em;
    text-align: start;
    vertical-align: top;
    border-block-start: 1px solid var(--color-border);
  }

  &:where(th:first-child, td:first-child) {
    padding-inline-start: 0;
  }

  &:where(th[align='center'], td[align='center']) {
    text-align: center;
  }

  &:where(th[align='right'], td[align='right']) {
    text-align: end;
  }

  &:where(li > pre) {
    margin-block-start: calc(0.5em / 0.875);
  }

  @media print {
    &:where(pre, table, blockquote, figure) {
      break-inside: avoid;
    }

    &:where(h1, h2, h3, h4) {
      break-after: avoid;
    }
  }

  @media (forced-colors: active) {
    &:where(:not(pre) > code) {
      border: 1px solid;
    }
  }
}

.chat-markdown
  > :where([data-slot]):not(
    :where(.not-typeset, [data-not-typeset], .not-typeset *, [data-not-typeset] *)
  ) {
  margin-block-start: var(--typeset-flow);
}

.chat-markdown
  > :where(:first-child):not(
    :where(.not-typeset, [data-not-typeset], .not-typeset *, [data-not-typeset] *)
  ),
.chat-markdown
  > :where(:first-child)
  > :where(:first-child):not(
    :where(.not-typeset, [data-not-typeset], .not-typeset *, [data-not-typeset] *)
  ),
.chat-markdown
  :where(
    li > :first-child,
    blockquote > :first-child,
    td > :first-child,
    th > :first-child,
    dd > :first-child,
    figure > :first-child,
    figure > picture > img
  ):not(:where(.not-typeset, [data-not-typeset], .not-typeset *, [data-not-typeset] *)) {
  margin-block-start: 0;
}
</style>
