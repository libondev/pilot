import { parseHTML } from 'linkedom'
import { describe, expect, it } from 'vite-plus/test'
import { collectBodyChunks, findMatchesInChunks } from './chat-find-dom.js'

const matchedTextOf = (
  html: string,
  query: string,
  caseSensitive = false,
): { start: string; end: string; startOffset: number; endOffset: number }[] => {
  const { document } = parseHTML(`<div>${html}</div>`)
  const chunks = collectBodyChunks(document)
  const matches = findMatchesInChunks(chunks, query, caseSensitive)

  return matches.map((match) => ({
    start: match.startNode.data,
    end: match.endNode.data,
    startOffset: match.startOffset,
    endOffset: match.endOffset,
  }))
}

describe('chat-find-dom', () => {
  it('matches across inline elements inside a paragraph', () => {
    const html = `
      <div data-chat-find-body>
        <p>Run <code>pnpm test</code> with <a href="https://example.com"><span>flags</span></a> now.</p>
      </div>
    `
    const matches = matchedTextOf(html, 'pnpm test with flags')

    expect(matches).toEqual([
      {
        start: 'pnpm test',
        end: 'flags',
        startOffset: 0,
        endOffset: 5,
      },
    ])
  })

  it('does not match across block boundaries or line breaks', () => {
    const html = `
      <div data-chat-find-body>
        <p>Hello</p>
        <p>World</p>
        <table><tr><td>foo</td><td>bar</td></tr></table>
        <p>alpha<br />beta</p>
        <div class="pxd-code-block">
          <div class="pxd-code-block--line"><code>one</code></div>
          <div class="pxd-code-block--line"><code>two</code></div>
        </div>
      </div>
    `

    expect(matchedTextOf(html, 'HelloWorld')).toEqual([])
    expect(matchedTextOf(html, 'foobar')).toEqual([])
    expect(matchedTextOf(html, 'alphabeta')).toEqual([])
    expect(matchedTextOf(html, 'onetwo')).toEqual([])
    expect(matchedTextOf(html, 'one')).toHaveLength(1)
    expect(matchedTextOf(html, 'two')).toHaveLength(1)
  })

  it('ignores content outside [data-chat-find-body]', () => {
    const html = `
      <div class="thinking">needle in thinking</div>
      <div class="tool-call">needle in tool</div>
      <footer>needle in footer</footer>
      <div data-chat-find-body><p>needle in answer</p></div>
    `

    expect(matchedTextOf(html, 'needle')).toEqual([
      {
        start: 'needle in answer',
        end: 'needle in answer',
        startOffset: 0,
        endOffset: 6,
      },
    ])
  })

  it('skips buttons, aria-hidden nodes, data-chat-find-skip, and code block chrome', () => {
    const html = `
      <div data-chat-find-body>
        <p>Visible needle</p>
        <button>needle button</button>
        <span aria-hidden="true">needle hidden</span>
        <div data-chat-find-skip><span>needle skipped</span></div>
        <div class="pxd-code-block">
          <div class="pxd-code-block--tabs-bar">needle tab</div>
          <div class="pxd-code-block--header">needle header</div>
          <div class="pxd-code-block--line"><code>needle code</code></div>
        </div>
      </div>
    `

    expect(matchedTextOf(html, 'needle')).toEqual([
      {
        start: 'Visible needle',
        end: 'Visible needle',
        startOffset: 8,
        endOffset: 14,
      },
      {
        start: 'needle code',
        end: 'needle code',
        startOffset: 0,
        endOffset: 6,
      },
    ])
  })

  it('supports case sensitivity and escapes regex metacharacters', () => {
    const html = `
      <div data-chat-find-body>
        <p>Alpha alpha a+b*(c)?[1] aXb</p>
      </div>
    `

    expect(matchedTextOf(html, 'alpha', false)).toHaveLength(2)
    expect(matchedTextOf(html, 'alpha', true)).toHaveLength(1)
    expect(matchedTextOf(html, 'a+b*(c)?[1]', false)).toEqual([
      {
        start: 'Alpha alpha a+b*(c)?[1] aXb',
        end: 'Alpha alpha a+b*(c)?[1] aXb',
        startOffset: 12,
        endOffset: 23,
      },
    ])
  })
})
