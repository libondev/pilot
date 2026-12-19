import type { ComarkPlugin, MarkdownExitPlugin } from 'comark'

type ScanDelims = (
  start: number,
  canSplitWord: boolean,
) => { can_open: boolean; can_close: boolean; length: number }

type InlineState = { src: string; posMax: number; scanDelims: ScanDelims }

const cjkPunct =
  /[\u2014\u2018-\u201d\u2026\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/

/**
 * CommonMark's flanking rule refuses a delimiter run next to CJK punctuation, so `**这一句。**后面`
 * and `是**“引号”**` stay literal. The run is scanned again with that neighbour read as a letter,
 * keeping whichever side either scan allowed. Every delimiter run comes through here, which is how
 * GFM's `~~` gets the same relaxation.
 */
const plugin: MarkdownExitPlugin = (md) => {
  let base: ScanDelims | undefined

  function scanDelims(this: InlineState, start: number, canSplitWord: boolean) {
    const original = base as ScanDelims
    const res = original.call(this, start, canSplitWord)

    if (res.can_open && res.can_close) {
      return res
    }

    const prev = start - 1
    const next = start + res.length
    const fixPrev = !res.can_close && start > 0 && cjkPunct.test(this.src.charAt(prev))
    const fixNext = !res.can_open && next < this.posMax && cjkPunct.test(this.src.charAt(next))

    if (!fixPrev && !fixNext) {
      return res
    }

    // Run base scanDelims on a minimal (delim + 2) window instead of copying the full paragraph.
    const src = this.src
    const posMax = this.posMax
    let before = ''

    if (start > 0) {
      before = fixPrev ? 'a' : src.charAt(prev)
    }

    let after = ''

    if (next < posMax) {
      after = fixNext ? 'a' : src.charAt(next)
    }

    const localStart = before.length
    const windowSrc = before + src.slice(start, next) + after

    this.src = windowSrc
    this.posMax = windowSrc.length

    try {
      const retried = original.call(this, localStart, canSplitWord)

      return {
        can_open: retried.can_open || res.can_open,
        can_close: retried.can_close || res.can_close,
        length: res.length,
      }
    } finally {
      this.src = src
      this.posMax = posMax
    }
  }

  md.inline.ruler.before('text', 'cjk_emphasis', (state) => {
    const inline = state as unknown as InlineState

    if (inline.scanDelims === scanDelims) {
      return false
    }

    // Whatever the state carries, so a plugin that wrapped it first keeps its say
    base = inline.scanDelims
    inline.scanDelims = scanDelims

    return false
  })
}

export const cjkEmphasis: ComarkPlugin = {
  name: 'cjk-emphasis',
  markdownItPlugins: [plugin],
}
