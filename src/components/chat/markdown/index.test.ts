import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { nodeText } from './node.js'
import {
  clearStaticMarkdownCache,
  createStreamingMarkdownParser,
  getCachedMarkdown,
  parseStaticMarkdown,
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
})
