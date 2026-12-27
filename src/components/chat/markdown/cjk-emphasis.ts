import type { ComarkPlugin, MarkdownExitPlugin } from 'comark'

type DelimsResult = { can_open: boolean; can_close: boolean; length: number }

type InlineState = {
  src: string
  posMax: number
  scanDelims(start: number, canSplitWord: boolean): DelimsResult
}
type InlineStateCtor = new (...args: any[]) => InlineState

const cjkPunct =
  /[\u2014\u2018-\u201d\u2026\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/

/**
 * CommonMark's flanking rule refuses a delimiter run next to CJK punctuation, so `**这一句。**后面`
 * and `是**“引号”**` stay literal. The run is scanned again with that neighbour read as a letter,
 * keeping whichever side either scan allowed. Every delimiter run comes through here, which is how
 * GFM's `~~` gets the same relaxation.
 */
const plugin: MarkdownExitPlugin = (md) => {
  // Subclass per parser instance to avoid an inline ruler check on every tokenization step.
  const BaseState = md.inline.State as unknown as InlineStateCtor

  class CjkInlineState extends BaseState {
    override scanDelims(start: number, canSplitWord: boolean) {
      const res = super.scanDelims(start, canSplitWord)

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
        const retried = super.scanDelims(localStart, canSplitWord)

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
  }

  md.inline.State = CjkInlineState as unknown as typeof md.inline.State
}

export const cjkEmphasis: ComarkPlugin = {
  name: 'cjk-emphasis',
  markdownItPlugins: [plugin],
}
