import { isDrivePath, isUncPath } from '../../../../shared/core/path-text.js'
import { filePathOfUrl } from './file-link.js'

/** A code span shows its text verbatim, so it becomes a link only when the whole text names
 * something a reader can open: a command or a dotted identifier stays code. */

const url = /^https?:\/\/\S+$/i

/** Windows names cannot carry these characters, so their presence means the span is not a path. */
const invalidName = /[<>|?*"\r\n]/
const extension = /\.[a-z0-9]{1,12}$/i
const separator = /[\\/]/

/** A location is part of a citation, not of the file: `src/a.ts:42` opens `src/a.ts`. */
const location = /:\d+(?::\d+)?$/

/** A relative path carries a directory; a bare name is a word the model happens to spell with a dot.
 * A drive or network path names its own root, so only it may contain spaces. */
const isFilePath = (value: string) => {
  if (!extension.test(value) || invalidName.test(value)) {
    return false
  }

  if (isDrivePath(value) || isUncPath(value)) {
    return true
  }

  return separator.test(value) && !value.startsWith('/') && !/\s/.test(value)
}

/** The href a code span should open, empty when the span is not a target. */
export const inlineLinkHref = (code: string): string => {
  const text = code.trim()

  if (url.test(text)) {
    return text
  }

  const filePath = filePathOfUrl(text).replace(location, '')

  if (filePath) {
    return extension.test(filePath) && !invalidName.test(filePath) ? text.replace(location, '') : ''
  }

  const path = text.replace(location, '')

  return isFilePath(path) ? path : ''
}
