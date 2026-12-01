import { autoCloseMarkdown } from 'comark'
import { cjkEmphasis } from './cjk-emphasis.js'

export const markdownPlugins = [cjkEmphasis]

// Comark's healer appends a stray `**` to finished emphasis such as `**a b**c`
// (https://github.com/comarkdown/comark/issues/644), so only streaming text is healed
export const markdownOptions = {
  autoClose: (markdown: string, streaming = false) =>
    streaming
      ? autoCloseMarkdown(markdown, { frontmatter: true, dropTrailingOpeners: true })
      : markdown,
}
