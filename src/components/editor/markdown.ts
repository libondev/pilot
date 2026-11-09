import type { Element, MarkdownConfig } from '@lezer/markdown'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { tags } from '@lezer/highlight'

// Left to the defaults, a leading `---` opens a paragraph and the closing `---` turns it into a
// setext heading, so a frontmatter block is highlighted as one oversized heading.
const frontmatter: MarkdownConfig = {
  defineNodes: [
    { name: 'Frontmatter', block: true },
    { name: 'FrontmatterMark', style: tags.processingInstruction },
    { name: 'FrontmatterKey', style: tags.propertyName },
  ],
  parseBlock: [
    {
      name: 'Frontmatter',
      before: 'HorizontalRule',
      parse(cx, line) {
        if (cx.lineStart > 0 || !/^---\s*$/.test(line.text) || !/^[\w-]+\s*:/.test(cx.peekLine())) {
          return false
        }

        const from = cx.lineStart
        const marks: Element[] = [cx.elt('FrontmatterMark', from, from + line.text.length)]
        let closed = false

        while (cx.nextLine()) {
          const start = cx.lineStart
          const end = start + line.text.length

          if (/^---\s*$/.test(line.text)) {
            marks.push(cx.elt('FrontmatterMark', start, end))
            closed = true
            break
          }

          const colon = line.text.indexOf(':')

          if (colon > 0) {
            marks.push(cx.elt('FrontmatterKey', start, start + colon))
          }
        }

        if (closed) {
          cx.nextLine()
        }

        cx.addElement(cx.elt('Frontmatter', from, cx.prevLineEnd(), marks))

        return true
      },
    },
  ],
}

/** GFM plus frontmatter: what a skill or an instruction file actually contains. */
export const markdownSupport = () =>
  markdown({ base: markdownLanguage, extensions: frontmatter })
