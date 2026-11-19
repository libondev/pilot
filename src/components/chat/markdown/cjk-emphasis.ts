import type { ComarkPlugin, MarkdownExitPlugin } from 'comark'

type ScanDelims = (
  start: number,
  canSplitWord: boolean,
) => { can_open: boolean; can_close: boolean; length: number }

type InlineState = { src: string; posMax: number; scanDelims: ScanDelims }

// CommonMark 把标点当作词边界：`**月亮。**两个` 的闭合定界符左边是句号、右边是汉字，不算 right-flanking，于是 strong 失效。
// 这里在判定失败时把紧贴定界符的 CJK 标点临时换成字母，再用解析器自己的逻辑重算一次。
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

  const src = this.src
  let patched = src

  if (fixNext) {
    patched = patched.slice(0, next) + 'a' + patched.slice(next + 1)
  }

  if (fixPrev) {
    patched = patched.slice(0, prev) + 'a' + patched.slice(prev + 1)
  }

  this.src = patched

  try {
    const retried = original.call(this, start, canSplitWord)

    return {
      can_open: retried.can_open || res.can_open,
      can_close: retried.can_close || res.can_close,
      length: res.length,
    }
  } finally {
    this.src = src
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
