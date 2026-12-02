import { parseMarkdown } from 'comark'
import { describe, expect, it } from 'vite-plus/test'
import { markdownOptions, markdownPlugins } from './options.js'

const source =
  '3. **题集有标定**：每一道题和每一条 Rubric 都经过内部小样本试测，拿得出**难度分布、梯队区分度、人机评分一致性（$\\kappa / r$）**三组硬数据。'

describe('markdownOptions', () => {
  it('parses emphasis closed before CJK punctuation without leaving a stray marker', async () => {
    const tree = await parseMarkdown(source, { ...markdownOptions, plugins: markdownPlugins })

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
})
