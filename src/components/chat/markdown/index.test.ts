import { parseMarkdown } from 'comark'
import { describe, expect, it } from 'vite-plus/test'
import { markdownPlugins } from './options.js'

const source =
  '3. **题集有标定**：每一道题和每一条 Rubric 都经过内部小样本试测，拿得出**难度分布、梯队区分度、人机评分一致性（$\\kappa / r$）**三组硬数据。'

describe('markdownPlugins', () => {
  it('parses emphasis closed before CJK punctuation without leaving a stray marker', async () => {
    const tree = await parseMarkdown(source, { plugins: markdownPlugins })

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
    const tree = await parseMarkdown('是**“引号”**啊', { plugins: markdownPlugins })

    expect(tree.nodes).toEqual([['p', {}, '是', ['strong', {}, '“引号”'], '啊']])
  })

  it('relaxes the run a GFM strikethrough closes on', async () => {
    const tree = await parseMarkdown('~~删除。~~后面', { plugins: markdownPlugins })

    expect(tree.nodes).toEqual([['p', {}, ['del', {}, '删除。'], '后面']])
  })

  it('keeps the path and location a file link carries', async () => {
    const tree = await parseMarkdown('[use-mention.ts](E:/Codes/pxd/src/use-mention.ts:436)', {
      plugins: markdownPlugins,
    })

    expect(tree.nodes).toEqual([
      ['p', {}, ['a', { href: 'E:/Codes/pxd/src/use-mention.ts:436' }, 'use-mention.ts']],
    ])
  })

  it('percent-encodes spaces in an angle-bracketed markdown target', async () => {
    const tree = await parseMarkdown('[use-mention.ts](<E:/My Files/use-mention.ts:436>)', {
      plugins: markdownPlugins,
    })

    expect(tree.nodes).toEqual([
      ['p', {}, ['a', { href: 'E:/My%20Files/use-mention.ts:436' }, 'use-mention.ts']],
    ])
  })
})
