<script setup lang="ts">
import type { ComarkParseFn, MarkdownDocument as MarkdownAst } from 'comark'
import { MarkdownDocument } from '@comark/vue'
import { useIntersectionObserver } from 'pxd/composables/use-intersection-observer'
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { useThrottleMarkdownRender } from '../../composables/use-throttle-markdown-render.js'
import { provideMarkdownStreaming } from '../../contexts/markdown.js'
import { markdownComponents } from './markdown/index.js'
import { isNearViewport, PARSE_MARGIN_PX } from './markdown/near-viewport.js'
import {
  createStreamingMarkdownParser,
  getCachedMarkdown,
  parseStaticMarkdown,
  primeStaticMarkdownCache,
} from './markdown/parser.js'
import {
  sameFrozenTexts,
  splitStreamingMarkdown,
  trailingBlockKind,
  type FrozenBlockTrail,
} from './markdown/split-blocks.js'

const props = defineProps<{
  value: string
  streaming?: boolean
  compact?: boolean
  searchable?: boolean
}>()

provideMarkdownStreaming(computed(() => props.streaming === true))

const shown = useThrottleMarkdownRender(
  () => props.value,
  () => props.streaming === true,
)

type FrozenChunk = {
  ast: MarkdownAst
  ends?: FrozenBlockTrail
}

const toFrozenChunks = (docs: readonly MarkdownAst[]): FrozenChunk[] =>
  docs.flatMap((ast) => (ast.nodes.length ? [{ ast, ends: trailingBlockKind(ast) }] : []))

const initialStreaming = props.streaming === true
const initialText = shown.value.trim()
const initialTree = initialStreaming ? null : (getCachedMarkdown(initialText) ?? null)
const tree = shallowRef<MarkdownAst | null>(initialTree)
const frozenChunks = shallowRef<FrozenChunk[]>([])

const rootRef = shallowRef<HTMLElement>()
const observeTarget = shallowRef<HTMLElement>()
let streamingParser: ComarkParseFn | undefined
let renderedText = initialTree ? initialText : undefined
let renderedStreaming: boolean | undefined = initialTree ? false : undefined
let requestSeq = 0
let deferredPending: { text: string; seq: number } | undefined
let frozenTexts: string[] = []
let frozenCache: MarkdownAst[] = []
let lastStreamedText = ''
let lastStreamedDoc: MarkdownAst | null = null

const flushDeferred = () => {
  observeTarget.value = undefined
  const pending = deferredPending
  deferredPending = undefined

  if (!pending || pending.seq !== requestSeq || props.streaming) {
    return
  }

  void parseStaticMarkdown(pending.text).then((result) => {
    if (pending.seq === requestSeq) {
      frozenTexts = []
      frozenCache = []
      frozenChunks.value = []
      tree.value = result
    }
  })
}

useIntersectionObserver(
  observeTarget,
  (items) => {
    if (items.some(({ entry }) => entry.isIntersecting)) {
      flushDeferred()
    }
  },
  { rootMargin: `${PARSE_MARGIN_PX}px` },
)

const armDeferred = (el: HTMLElement) => {
  if (!deferredPending) {
    return
  }

  const rect = el.getBoundingClientRect()

  if (isNearViewport(rect, { width: window.innerWidth, height: window.innerHeight })) {
    flushDeferred()
    return
  }

  observeTarget.value = el
}

const scheduleDeferred = (trimmed: string, seq: number) => {
  deferredPending = { text: trimmed, seq }

  if (typeof IntersectionObserver === 'undefined') {
    flushDeferred()
    return
  }

  if (rootRef.value) {
    armDeferred(rootRef.value)
  }
}

const render = (raw: string, streaming: boolean) => {
  const trimmed = raw.trim()

  if (trimmed === renderedText && streaming === renderedStreaming) {
    return
  }

  observeTarget.value = undefined
  deferredPending = undefined

  if (streaming) {
    streamingParser ??= createStreamingMarkdownParser()
  } else {
    streamingParser = undefined
    lastStreamedText = ''
    lastStreamedDoc = null
    const cached = getCachedMarkdown(trimmed)

    if (cached) {
      requestSeq += 1
      renderedText = trimmed
      renderedStreaming = false
      frozenTexts = []
      frozenCache = []
      frozenChunks.value = []
      tree.value = cached
      return
    }
  }

  const seq = ++requestSeq
  renderedText = trimmed
  renderedStreaming = streaming

  if (!streaming) {
    scheduleDeferred(trimmed, seq)
    return
  }

  const { frozen, tail } = splitStreamingMarkdown(trimmed)

  if (!frozen.length) {
    if (frozenChunks.value.length) {
      frozenTexts = []
      frozenCache = []
      frozenChunks.value = []
    }

    void streamingParser!(tail, { streaming: true }).then((result) => {
      if (seq === requestSeq) {
        lastStreamedText = tail
        lastStreamedDoc = result
        tree.value = result
      }
    })
    return
  }

  lastStreamedText = ''
  lastStreamedDoc = null

  if (sameFrozenTexts(frozen, frozenTexts) && frozenCache.length === frozen.length) {
    void streamingParser!(tail, { streaming: true }).then((nextTail) => {
      if (seq === requestSeq) {
        tree.value = nextTail
      }
    })
    return
  }

  const prefixTasks = frozen.map((chunk, index) => {
    if (index < frozenTexts.length && frozenTexts[index] === chunk && frozenCache[index]) {
      return Promise.resolve(frozenCache[index]!)
    }

    return parseStaticMarkdown(chunk)
  })

  void Promise.all([Promise.all(prefixTasks), streamingParser!(tail, { streaming: true })]).then(
    ([nextFrozen, nextTail]) => {
      if (seq === requestSeq) {
        frozenTexts = frozen
        frozenCache = nextFrozen
        frozenChunks.value = toFrozenChunks(nextFrozen)
        tree.value = nextTail
      }
    },
  )
}

watch(rootRef, (el) => {
  if (el) {
    armDeferred(el)
  }
})

watch(
  [shown, () => props.streaming === true],
  ([text, streaming]) => {
    render(text, streaming)
  },
  { immediate: true },
)

onUnmounted(() => {
  if (
    props.streaming &&
    !frozenChunks.value.length &&
    lastStreamedDoc &&
    lastStreamedText === renderedText
  ) {
    primeStaticMarkdownCache(lastStreamedText, lastStreamedDoc)
  }

  deferredPending = undefined
  requestSeq += 1
  streamingParser = undefined
  frozenTexts = []
  frozenCache = []
  lastStreamedText = ''
  lastStreamedDoc = null
})
</script>

<template>
  <div
    ref="rootRef"
    class="chat-markdown"
    :class="{ 'chat-markdown--compact': compact }"
    :data-chat-find-body="searchable ? '' : undefined"
  >
    <template v-if="frozenChunks.length">
      <Suspense v-for="(chunk, index) in frozenChunks" :key="index">
        <MarkdownDocument
          :data-ends="chunk.ends"
          :value="chunk.ast"
          :streaming="false"
          :components="markdownComponents"
        />
      </Suspense>
    </template>

    <Suspense v-if="tree">
      <MarkdownDocument :value="tree" :streaming="streaming" :components="markdownComponents" />

      <template #fallback>
        <span v-if="!frozenChunks.length" class="whitespace-pre-wrap">{{ shown }}</span>
      </template>
    </Suspense>

    <span v-else class="whitespace-pre-wrap">{{ shown }}</span>
  </div>
</template>

<style lang="postcss">
.pxd-reasoning--content.chat-markdown {
  color: var(--color-gray-900);
}

.chat-markdown.chat-markdown--compact {
  --typeset-leading: 1.5;
  --typeset-flow: 1em;
}

.chat-markdown {
  --typeset-font-body: var(--font-sans);
  --typeset-font-heading: var(--font-sans);
  --typeset-font-mono: var(--font-mono);
  --typeset-leading: 1.75;
  --typeset-flow: 1.25em;

  font-family: var(--typeset-font-body);
  line-height: var(--typeset-leading);
  overflow-wrap: break-word;
  margin-trim: block-start;
}

.chat-markdown p {
  margin-block-start: var(--typeset-flow);
  margin-block-end: 0;
}

.chat-markdown h1,
.chat-markdown h2,
.chat-markdown h3,
.chat-markdown h4,
.chat-markdown h5,
.chat-markdown h6 {
  color: var(--color-foreground, currentColor);
  font-family: var(--typeset-font-heading);
  font-weight: 600;
  margin-block-end: 0;
}

.chat-markdown h4,
.chat-markdown h5,
.chat-markdown h6 {
  line-height: 1.5;
}

.chat-markdown h1 {
  font-size: 1.75em;
  line-height: 1.3;
  margin-block-start: var(--typeset-flow);
}

.chat-markdown h2 {
  font-size: 1.25em;
  line-height: 1.4;
  margin-block-start: calc(var(--typeset-flow) * 1.4);
}

.chat-markdown h3 {
  font-size: 1.125em;
  line-height: 1.45;
  margin-block-start: var(--typeset-flow);
}

.chat-markdown h4 {
  font-size: 1em;
  margin-block-start: var(--typeset-flow);
}

.chat-markdown h5 {
  font-size: 0.875em;
  margin-block-start: calc(var(--typeset-flow) / 0.875);
}

.chat-markdown h6 {
  font-size: 0.8125em;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  margin-block-start: calc(var(--typeset-flow) / 0.8125);
}

.chat-markdown h5,
.chat-markdown h6,
.chat-markdown del,
.chat-markdown s,
.chat-markdown dd,
.chat-markdown figcaption,
.chat-markdown caption,
.chat-markdown .footnotes,
.chat-markdown [data-footnotes] {
  color: var(--color-foreground-secondary);
}

.chat-markdown [id] {
  scroll-margin-block-start: var(--typeset-flow);
}

.chat-markdown h1 + *,
.chat-markdown h2 + *,
.chat-markdown h3 + *,
.chat-markdown h4 + *,
.chat-markdown h5 + *,
.chat-markdown h6 + * {
  margin-block-start: 1em;
}

.chat-markdown > [data-ends='heading'] + .comark-content > :first-child {
  margin-block-start: 1em;
}

.chat-markdown ul,
.chat-markdown ol,
.chat-markdown details,
.chat-markdown dl,
.chat-markdown blockquote,
.chat-markdown hr + h1,
.chat-markdown hr + h2,
.chat-markdown hr + h3,
.chat-markdown hr + h4,
.chat-markdown math[display='block'],
.chat-markdown img,
.chat-markdown video,
.chat-markdown figure,
.chat-markdown table {
  margin-block-start: var(--typeset-flow);
  margin-block-end: 0;
}

.chat-markdown > [data-ends='hr'] + .comark-content > :is(h1, h2, h3, h4):first-child {
  margin-block-start: var(--typeset-flow);
}

.chat-markdown h1 code,
.chat-markdown h2 code,
.chat-markdown h3 code,
.chat-markdown h4 code {
  font-size: 0.9em;
}

.chat-markdown a {
  color: var(--color-blue-900);
  font-weight: 500;
  text-decoration-line: underline;
  text-decoration-color: color-mix(in oklab, currentColor 30%, transparent);
}

.chat-markdown a:hover {
  text-decoration-color: currentColor;
}

.chat-markdown a:focus-visible {
  outline: 2px solid var(--color-ring, currentColor);
  outline-offset: 2px;
  border-radius: 0.125em;
}

.chat-markdown strong,
.chat-markdown b {
  font-weight: 600;
}

.chat-markdown h5,
.chat-markdown h6,
.chat-markdown sup a,
.chat-markdown summary,
.chat-markdown kbd,
.chat-markdown dt,
.chat-markdown thead th,
.chat-markdown tbody th,
.chat-markdown tfoot th {
  font-weight: 500;
}

.chat-markdown mark {
  background-color: color-mix(in oklab, oklch(0.86 0.17 95) 40%, transparent);
  color: inherit;
  padding: 0.05em 0.15em;
  border-radius: 0.2em;
}

.chat-markdown abbr[title] {
  text-decoration-line: underline;
  text-decoration-style: dotted;
  text-underline-offset: 0.2em;
  cursor: help;
}

.chat-markdown del,
.chat-markdown s {
  text-decoration-line: line-through;
}

.chat-markdown sup,
.chat-markdown sub {
  font-size: 0.75em;
  line-height: 0;
  position: relative;
  vertical-align: baseline;
}

.chat-markdown sup {
  top: -0.5em;
}

.chat-markdown sub {
  bottom: -0.25em;
}

.chat-markdown sup a {
  text-decoration-line: none;
}

.chat-markdown ul {
  list-style-type: disc;
}

.chat-markdown ol {
  list-style-type: decimal;
}

.chat-markdown ul ul {
  list-style-type: circle;
}

.chat-markdown ul ul ul {
  list-style-type: square;
}

.chat-markdown ol[type='a' i] {
  list-style-type: lower-alpha;
}

.chat-markdown ol[type='i' i] {
  list-style-type: lower-roman;
}

.chat-markdown ol[type='A' s] {
  list-style-type: upper-alpha;
}

.chat-markdown ol[type='I' s] {
  list-style-type: upper-roman;
}

.chat-markdown ul,
.chat-markdown ol {
  padding-inline-start: 1.5em;
}

.chat-markdown li {
  margin-block-start: 0.5em;
  padding-inline-start: 0.4em;
}

.chat-markdown li > p,
.chat-markdown li > ul,
.chat-markdown li > ol,
.chat-markdown li > blockquote,
.chat-markdown li > table,
.chat-markdown li > figure {
  margin-block-start: 0.5em;
}

.chat-markdown ul > li::marker,
.chat-markdown ol > li::marker,
.chat-markdown summary::marker {
  color: var(--color-foreground-secondary);
}

.chat-markdown ul.contains-task-list {
  list-style-type: none;
  padding-inline-start: 0.25em;
}

.chat-markdown li.task-list-item > input[type='checkbox'] {
  margin-inline-end: 0.5em;
  vertical-align: -0.1em;
  accent-color: var(--color-primary, currentColor);
}

.chat-markdown summary {
  cursor: pointer;
}

.chat-markdown kbd,
.chat-markdown :not(pre) > code:not(.pxd-code-block *) {
  font-size: 0.85em;
  border-radius: min(calc(var(--radius, 0.5em) * 0.6), 0.35em);
}

.chat-markdown kbd {
  font-family: inherit;
  border: 1px solid var(--color-border);
  border-block-end-width: 2px;
  padding: 0.0625em 0.35em;
}

.chat-markdown dt {
  margin-block-start: 1em;
}

.chat-markdown dt + dt {
  margin-block-start: 0.25em;
}

.chat-markdown dd {
  margin-block-start: 0.25em;
  margin-inline-start: 0;
  padding-inline-start: 1em;
}

.chat-markdown :not(pre) > code:not(.pxd-code-block *),
.chat-markdown pre:not(.pxd-code-block *) {
  background-color: var(--color-muted, color-mix(in oklab, currentColor 8%, transparent));
  font-family: var(--typeset-font-mono);
}

.chat-markdown :not(pre) > code:not(.pxd-code-block *) {
  font-weight: 400;
  vertical-align: 1px;
  padding: 0.125em 0.3em;
}

.chat-markdown pre:not(.pxd-code-block *) {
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

.chat-markdown pre:not(.pxd-code-block *) code {
  background-color: transparent;
  font-family: inherit;
  font-size: inherit;
  font-weight: inherit;
  padding: 0;
  border-radius: 0;
}

.chat-markdown blockquote {
  border-inline-start: 2px solid var(--color-border);
  padding-inline-start: 1em;
  margin-inline: 0;
}

.chat-markdown hr {
  border: 0;
  border-block-start: 1px solid var(--color-border);
  margin-block-start: calc(var(--typeset-flow) * 2.4);
  margin-block-end: 0;
}

.chat-markdown .footnotes,
.chat-markdown [data-footnotes] {
  margin-block-start: calc(var(--typeset-flow) * 2);
  border-block-start: 1px solid var(--color-border);
  padding-block-start: var(--typeset-flow);
  font-size: 0.875em;
}

.chat-markdown math[display='block'] {
  overflow-x: auto;
  overflow-y: hidden;
  padding-block: 0.25em;
}

.chat-markdown img,
.chat-markdown video {
  border-radius: var(--radius, 0.5em);
  max-width: 100%;
  height: auto;
}

.chat-markdown p img {
  margin-block-start: 0;
}

.chat-markdown figure {
  margin-inline: 0;
}

.chat-markdown figcaption,
.chat-markdown caption {
  font-size: 0.875em;
  text-align: center;
  margin-block-start: calc(0.75em / 0.875);
}

.chat-markdown caption {
  caption-side: bottom;
}

.chat-markdown table {
  max-width: 100%;
  font-size: 1em;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
  border-collapse: separate;
  border-spacing: 0;
  border-block-end: 1px solid var(--color-border);
}

.chat-markdown .typeset-scroll {
  overflow-x: auto;
  margin-block-start: var(--typeset-flow);
}

.chat-markdown .typeset-scroll > * {
  margin-block-start: 0;
}

.chat-markdown .typeset-scroll table {
  width: max-content;
  max-width: none;
}

.chat-markdown thead th {
  text-align: start;
  white-space: nowrap;
  padding: 0.65em 1em;
}

.chat-markdown tbody :is(td, th),
.chat-markdown tfoot :is(td, th) {
  padding: 0.75em 1em;
  text-align: start;
  vertical-align: top;
  border-block-start: 1px solid var(--color-border);
}

.chat-markdown th:first-child,
.chat-markdown td:first-child {
  padding-inline-start: 0;
}

.chat-markdown th[align='center'],
.chat-markdown td[align='center'] {
  text-align: center;
}

.chat-markdown th[align='right'],
.chat-markdown td[align='right'] {
  text-align: end;
}

.chat-markdown li > pre:not(.pxd-code-block *) {
  margin-block-start: calc(0.5em / 0.875);
}

@media print {
  .chat-markdown pre:not(.pxd-code-block *),
  .chat-markdown table,
  .chat-markdown blockquote,
  .chat-markdown figure {
    break-inside: avoid;
  }

  .chat-markdown h1,
  .chat-markdown h2,
  .chat-markdown h3,
  .chat-markdown h4 {
    break-after: avoid;
  }
}

@media (forced-colors: active) {
  .chat-markdown :not(pre) > code:not(.pxd-code-block *) {
    border: 1px solid;
  }
}

.chat-markdown > :first-child,
.chat-markdown > :first-child > :first-child,
.chat-markdown li > :first-child,
.chat-markdown blockquote > :first-child,
.chat-markdown td > :first-child,
.chat-markdown th > :first-child,
.chat-markdown dd > :first-child,
.chat-markdown figure > :first-child,
.chat-markdown figure > picture > img {
  margin-block-start: 0;
}
</style>
