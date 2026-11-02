/**
 * A title is read in a narrow column, so it has to be the words the user wrote: what they attached,
 * quoted or pasted is dropped before the first line of prose is kept.
 */

const maxLength = 60
const maxReplyLength = 30

const fenced = /^[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*(?:`{3,}|~{3,})[^\n]*$/gm
const openFence = /(?:^|\n)[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*$/

const image = /!\[[^\]]*\]\([^)]*\)/g
const link = /\[([^\]]*)\]\([^)]*\)/g
const autolink = /<(?:https?:\/\/|mailto:)[^>]*>/gi
const url = /\b(?:https?:\/\/|www\.)[^\s<>"'`）】]*/gi
const mention = /(?<![\w])@[^\s，。；：、（）【】「」《》,;!?()[\]{}"'`<>]+/g
const barePath =
  /(?<![\w])(?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|\/(?=[\w.-]))[^\s，。；：、（）【】「」《》,;!?()[\]{}"'`<>]*/g
const markup = /<\/?[a-zA-Z][^>]*>/g
const word = /[\p{L}\p{N}]/u

const clipped = (text: string, length = maxLength) => {
  const chars = Array.from(text)

  if (chars.length <= length) {
    return chars.join('').trim()
  }

  const cut = chars.slice(0, length).join('')
  const partial = /[A-Za-z0-9]+$/.exec(cut)

  // The cap landed inside a Latin word: one word fewer reads better than half a word
  if (partial && /[A-Za-z0-9]/.test(chars[length]) && /\s/.test(cut.slice(0, partial.index))) {
    return cut.slice(0, partial.index).trim()
  }

  return cut.trim()
}

const hasWord = (text: string) => word.test(text)

const baseName = (token: string) => {
  const path = token.replace(/#.*$/, '').replace(/[\\/]+$/, '')

  return (path.split(/[\\/]/).pop() ?? '').replace(/[.,;:!?，。；：！？]+$/, '')
}

const tidy = (line: string) =>
  line
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/^\s*\d{1,2}[.)]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()

/** Pasted code survives the fence removal when it was never fenced, e.g. one copied line. */
const looksLikeCode = (line: string) => {
  if (/[;{}]\s*$/.test(line)) {
    return true
  }

  const chars = Array.from(line).filter((char) => !/\s/.test(char))

  if (chars.length < 6) {
    return false
  }

  return chars.filter((char) => word.test(char)).length / chars.length < 0.55
}

const withoutLinks = (line: string) =>
  line
    .replace(image, ' ')
    .replace(autolink, ' ')
    .replace(link, '$1')
    .replace(url, ' ')
    .replace(markup, ' ')

const titleOfLine = (line: string) => {
  // A mention is dropped whole: the chip already showed the path, and a list of them would be the
  // only thing left of the title. A path typed into the sentence keeps its file name instead.
  const stripped = withoutLinks(line).replace(mention, ' ')

  if (!hasWord(stripped.replace(barePath, ' '))) {
    return ''
  }

  const text = tidy(stripped.replace(barePath, (token) => ` ${baseName(token)} `))

  return text && !looksLikeCode(text) ? text : ''
}

/** What is left when a message held nothing but attachments, so a bare path still names something. */
const fallbackLine = (line: string) =>
  tidy(
    withoutLinks(line)
      .replace(mention, (token) => ` ${baseName(token)} `)
      .replace(barePath, (token) => ` ${baseName(token)} `),
  )

const firstLine = (text: string) =>
  text
    .split('\n')
    .map((line) => fallbackLine(line) || tidy(line))
    .find((line) => line && !/^(?:`{3,}|~{3,})/.test(line)) ?? ''

export const titleFromPrompt = (text: string) => {
  const source = text.replace(/\r\n?/g, '\n').replace(fenced, '\n').replace(openFence, '\n')
  const picked: string[] = []

  for (const line of source.split('\n')) {
    const title = titleOfLine(line)

    if (!title) {
      continue
    }

    picked.push(title)

    if (picked.join(' ').length >= maxLength) {
      break
    }
  }

  return clipped(picked.join(' ') || firstLine(source) || firstLine(text))
}

/** A model answers with a line, sometimes wrapped in the quotes or the label the rules forbade. */
export const titleFromReply = (text: string) => {
  const lines = text
    .split('\n')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const line = lines.find((entry) => !/[:：]$/.test(entry)) ?? lines[0] ?? ''

  return clipped(
    line
      .replace(/^[\s"'“”‘’`*#]+/, '')
      .replace(/^[^：:\n]{0,6}(?:title|标题)\s*[:：]\s*/i, '')
      .replace(/[\s"'“”‘’`*]+$/, '')
      .replace(/[\s.。!！?？;；,，:：]+$/, ''),
    maxReplyLength,
  )
}
