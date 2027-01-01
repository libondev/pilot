import type { ChatMessage } from '../../../../shared/chat/chat.js'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { defineComponent, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { MarkdownTree } from './MarkdownTree.js'
import { nodeText } from './node.js'
import {
  clearStaticMarkdownCache,
  clearStreamedMarkdown,
  createStreamingMarkdownParser,
  getCachedMarkdown,
  parseStaticMarkdown,
  promoteStreamedMarkdown,
  setStreamedMarkdown,
  warmMessagesMarkdown,
} from './parser.js'

const source =
  '3. **题集有标定**：每一道题和每一条 Rubric 都经过内部小样本试测，拿得出**难度分布、梯队区分度、人机评分一致性（$\\kappa / r$）**三组硬数据。'

const collectTags = (nodes: unknown[], out: string[] = []): string[] => {
  for (const node of nodes) {
    if (!Array.isArray(node)) {
      continue
    }

    if (typeof node[0] === 'string') {
      out.push(node[0])
    }

    collectTags(node.slice(2), out)
  }

  return out
}

describe('markdown parser', () => {
  beforeEach(() => {
    clearStaticMarkdownCache()
  })

  it('parses emphasis closed before CJK punctuation without leaving a stray marker', async () => {
    const tree = await parseStaticMarkdown(source)

    expect(tree.nodes).toEqual([
      [
        'ol',
        { start: '3' },
        [
          'li',
          {},
          ['strong', {}, '题集有标定'],
          '：每一道题和每一条 Rubric 都经过内部小样本试测，拿得出',
          ['strong', {}, '难度分布、梯队区分度、人机评分一致性（$\\kappa / r$）'],
          '三组硬数据。',
        ],
      ],
    ])
  })

  it('parses emphasis opened after CJK punctuation', async () => {
    const tree = await parseStaticMarkdown('是**“引号”**啊')

    expect(tree.nodes).toEqual([['p', {}, '是', ['strong', {}, '“引号”'], '啊']])
  })

  it('relaxes the run a GFM strikethrough closes on', async () => {
    const tree = await parseStaticMarkdown('~~删除。~~后面')

    expect(tree.nodes).toEqual([['p', {}, ['del', {}, '删除。'], '后面']])
  })

  it('keeps the path and location a file link carries', async () => {
    const tree = await parseStaticMarkdown('[use-mention.ts](E:/Codes/pxd/src/use-mention.ts:436)')

    expect(tree.nodes).toEqual([
      ['p', {}, ['a', { href: 'E:/Codes/pxd/src/use-mention.ts:436' }, 'use-mention.ts']],
    ])
  })

  it('percent-encodes spaces in an angle-bracketed markdown target', async () => {
    const tree = await parseStaticMarkdown('[use-mention.ts](<E:/My Files/use-mention.ts:436>)')

    expect(tree.nodes).toEqual([
      ['p', {}, ['a', { href: 'E:/My%20Files/use-mention.ts:436' }, 'use-mention.ts']],
    ])
  })

  it('parses file:// links while keeping javascript: links literal', async () => {
    const fileUrl =
      'file:///e:/Codes/pilot/node_modules/pxd/dist/composables/_internal/use-form-control.ts#L16-L18'
    const fileTree = await parseStaticMarkdown(`[use-form-control.ts](${fileUrl})`)

    expect(fileTree.nodes).toEqual([['p', {}, ['a', { href: fileUrl }, 'use-form-control.ts']]])

    const unsafeTree = await parseStaticMarkdown('[bad](javascript:alert(1))')

    expect(unsafeTree.nodes).toEqual([['p', {}, '[bad](javascript:alert(1))']])
  })

  it('blocks dangerous raw HTML tags while keeping safe inline HTML', async () => {
    const dangerous =
      '<script>alert(1)</script>\n\n<style>body{color:red}</style>\n\n<iframe src="https://example.com"></iframe>\n\nPress <kbd>Enter</kbd> and <mark>note</mark>'
    const tree = await parseStaticMarkdown(dangerous)
    const tags = collectTags(tree.nodes)

    expect(tags).not.toContain('script')
    expect(tags).not.toContain('style')
    expect(tags).not.toContain('iframe')
    expect(tags).toContain('kbd')
    expect(tags).toContain('mark')
  })

  it('disables unused Comark default plugins and heading IDs', async () => {
    const doc = [
      '---',
      'title: not-frontmatter',
      '---',
      '',
      '## Heading Title',
      '',
      'Plain :not-a-component and text{foo=bar}',
    ].join('\n')

    const tree = await parseStaticMarkdown(doc)

    expect(tree.frontmatter).toEqual({})

    const heading = tree.nodes.find((node) => Array.isArray(node) && node[0] === 'h2')
    expect(heading).toBeDefined()
    expect((heading as [string, Record<string, unknown>])[1].id).toBeUndefined()

    const tags = collectTags(tree.nodes)
    expect(tags).toContain('hr')
    expect(tags).not.toContain('not-a-component')
    expect(nodeText(tree.nodes[tree.nodes.length - 1])).toBe(
      'Plain :not-a-component and text{foo=bar}',
    )
  })

  it('caches static parsed documents and serves empty input synchronously', async () => {
    expect(getCachedMarkdown('')).toEqual({ nodes: [], frontmatter: {}, meta: {} })
    expect(getCachedMarkdown('   \n  ')).toBe(getCachedMarkdown(''))

    const input = 'Hello **cache**'
    expect(getCachedMarkdown(input)).toBeUndefined()

    const [first, second] = await Promise.all([
      parseStaticMarkdown(input),
      parseStaticMarkdown(`  ${input}  `),
    ])
    expect(first).toBe(second)
    expect(getCachedMarkdown(input)).toBe(first)

    const third = await parseStaticMarkdown(input)
    expect(third).toBe(first)
  })

  it('auto-closes only when streaming is true', async () => {
    const parse = createStreamingMarkdownParser()

    const streamingTree = await parse('Hello **world', { streaming: true })
    expect(streamingTree.nodes).toEqual([
      ['p', expect.objectContaining({}), 'Hello ', ['strong', {}, 'world']],
    ])

    const staticTree = await parse('Hello **world', { streaming: false })
    expect(staticTree.nodes).toEqual([['p', {}, 'Hello **world']])
  })

  it('extracts text from single-child and multi-child nodes', () => {
    expect(nodeText(['pre', { language: 'ts' }, ['code', {}, 'const a = 1']])).toBe('const a = 1')
    expect(nodeText(['p', {}, 'a ', ['strong', {}, 'b'], ' c'])).toBe('a b c')
    expect(nodeText(null)).toBe('')
  })

  it('warms assistant text, embedded prompt parts, and non-wakeup user prompts', async () => {
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        seq: 1,
        role: 'user',
        content: '**User question**',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'u2',
        seq: 2,
        role: 'user',
        content: 'Internal wakeup',
        parts: [{ id: 'w1', type: 'wakeup' }],
        createdAt: '2026-01-01T00:00:01.000Z',
      },
      {
        id: 'a1',
        seq: 3,
        role: 'assistant',
        content: '',
        parts: [
          { id: 't1', type: 'text', text: '`assistant` reply' },
          { id: 'p1', type: 'prompt', text: 'embedded prompt', display: '**prompt display**' },
        ],
        createdAt: '2026-01-01T00:00:02.000Z',
      },
    ]

    await warmMessagesMarkdown(messages)

    expect(getCachedMarkdown('**User question**')).toBeDefined()
    expect(getCachedMarkdown('Internal wakeup')).toBeUndefined()
    expect(getCachedMarkdown('`assistant` reply')).toBeDefined()
    expect(getCachedMarkdown('**prompt display**')).toBeDefined()
  })

  it('caps warmMessagesMarkdown by tail maxChars while always keeping the newest text', async () => {
    const older = 'older message content'
    const middle = 'middle text'
    const tail = 'latest text'
    const messages: ChatMessage[] = [
      {
        id: 'm1',
        seq: 1,
        role: 'assistant',
        content: older,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'm2',
        seq: 2,
        role: 'assistant',
        content: middle,
        createdAt: '2026-01-01T00:00:01.000Z',
      },
      {
        id: 'm3',
        seq: 3,
        role: 'assistant',
        content: tail,
        createdAt: '2026-01-01T00:00:02.000Z',
      },
    ]

    await warmMessagesMarkdown(messages, { maxChars: tail.length + middle.length })

    expect(getCachedMarkdown(tail)).toBeDefined()
    expect(getCachedMarkdown(middle)).toBeDefined()
    expect(getCachedMarkdown(older)).toBeUndefined()

    // Cached tail texts still consume the budget so a repeat call does not pull older messages.
    await warmMessagesMarkdown(messages, { maxChars: tail.length + middle.length })
    expect(getCachedMarkdown(older)).toBeUndefined()

    clearStaticMarkdownCache()

    await warmMessagesMarkdown(messages, { maxChars: 3 })
    expect(getCachedMarkdown(tail)).toBeDefined()
    expect(getCachedMarkdown(middle)).toBeUndefined()
    expect(getCachedMarkdown(older)).toBeUndefined()
  })

  it('renders parsed AST synchronously with custom pre/a/img/table components', async () => {
    const doc = await parseStaticMarkdown(
      [
        'Hello [docs](https://example.com)',
        '',
        '```ts',
        'const x = 1',
        '```',
        '',
        '![pic](https://example.com/a.png)',
        '',
        '| A | B |',
        '| - | - |',
        '| 1 | 2 |',
      ].join('\n'),
    )
    const components = {
      pre: defineComponent({
        props: {
          __node: { type: Array, default: undefined },
          language: { type: String, default: undefined },
        },
        setup: (props) => () =>
          h('div', { class: 'custom-pre', 'data-lang': props.language }, nodeText(props.__node)),
      }),
      a: defineComponent({
        props: { href: { type: String, default: undefined } },
        setup:
          (props, { slots }) =>
          () =>
            h('a', { class: 'custom-link', href: props.href }, slots.default?.()),
      }),
      img: defineComponent({
        props: {
          src: { type: String, default: undefined },
          alt: { type: String, default: undefined },
        },
        setup: (props) => () => h('img', { class: 'custom-img', src: props.src, alt: props.alt }),
      }),
      table: defineComponent({
        setup:
          (_props, { slots }) =>
          () =>
            h('div', { class: 'custom-table' }, [h('table', {}, slots.default?.())]),
      }),
    }

    const html = await renderToString(h(MarkdownTree, { value: doc, components }))

    expect(html).toContain('class="comark-content"')
    expect(html).toContain('class="custom-link"')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('class="custom-pre"')
    expect(html).toContain('data-lang="ts"')
    expect(html).toContain('const x = 1')
    expect(html).toContain('class="custom-img"')
    expect(html).toContain('class="custom-table"')
  })

  it('lazily merges streamed AST slices on lookup and promotes them into staticCache on unmount', async () => {
    const token = Symbol('stream-slot')
    const frozenText = 'First paragraph\n\nSecond paragraph'
    const tailText = 'Trailing **text**'
    const fullText = `${frozenText}\n\n${tailText}`
    const [frozenDoc, tailDoc] = await Promise.all([
      parseStaticMarkdown(frozenText),
      parseStaticMarkdown(tailText),
    ])

    expect(getCachedMarkdown(fullText)).toBeUndefined()

    setStreamedMarkdown(token, fullText, tailDoc, [frozenDoc])

    const merged = getCachedMarkdown(fullText)

    expect(merged?.nodes).toEqual([...frozenDoc.nodes, ...tailDoc.nodes])
    // Second lookup reuses the materialized object; promote persists it into staticCache.
    expect(getCachedMarkdown(fullText)).toBe(merged)

    promoteStreamedMarkdown(token, fullText)
    clearStreamedMarkdown(token)

    expect(getCachedMarkdown(fullText)).toBe(merged)
  })
})
