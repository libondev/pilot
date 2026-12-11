import type { ComarkPlugin, MarkdownExitPlugin } from 'comark'

type ScanDelims = (
  start: number,
  canSplitWord: boolean,
) => { can_open: boolean; can_close: boolean; length: number }

type InlineState = { src: string; posMax: number; scanDelims: ScanDelims }

const cjkPunct =
  /[\u2014\u2018-\u201d\u2026\u3001-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/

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
  const before = start > 0 ? (fixPrev ? 'a' : src.charAt(prev)) : ''
  const after = next < posMax ? (fixNext ? 'a' : src.charAt(next)) : ''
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

const plugin: MarkdownExitPlugin = (md) => {
  md.inline.ruler.before('text', 'cjk_emphasis', (state) => {
    if (state.scanDelims !== scanDelims) {
      base ??= (Object.getPrototypeOf(state) as InlineState).scanDelims
      state.scanDelims = scanDelims
    }

    return false
  })
}

export const cjkEmphasis: ComarkPlugin = {
  name: 'cjk-emphasis',
  markdownItPlugins: [plugin],
}
