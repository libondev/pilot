import { parse } from 'yaml'
import { isRecord } from '../../shared/core/guards.js'
import { splitFrontmatter } from '../../shared/core/text-format.js'

/** Parses YAML frontmatter without importing the heavy `@earendil-works/pi-coding-agent` barrel. */
export const parseFrontmatter = <T extends Record<string, unknown> = Record<string, unknown>>(
  content: string,
): { frontmatter: T; body: string } => {
  const { head, body } = splitFrontmatter(content)

  return {
    frontmatter: (head ? (parse(head) ?? {}) : {}) as T,
    body,
  }
}

/** A value on one line: JSON is valid YAML, and it is the one form that never needs escaping rules. */
const inline = (value: unknown): string =>
  typeof value === 'string' || isRecord(value) || Array.isArray(value)
    ? JSON.stringify(value)
    : String(value)

const keyText = (key: string) => (/^[A-Za-z0-9_.-]+$/.test(key) ? key : JSON.stringify(key))

const emitValue = (value: unknown, indent: number): string => {
  if (Array.isArray(value)) {
    if (!value.length) {
      return ' []'
    }

    return value
      .map((entry) => {
        if (isRecord(entry)) {
          const entries = Object.entries(entry)

          if (!entries.length) {
            return `\n${' '.repeat(indent + 2)}- {}`
          }

          const [first, ...rest] = entries
          const head = `\n${' '.repeat(indent + 2)}- ${keyText(first[0])}:${emitValue(first[1], indent + 4)}`
          const tail = rest
            .map(
              ([key, val]) =>
                `\n${' '.repeat(indent + 4)}${keyText(key)}:${emitValue(val, indent + 4)}`,
            )
            .join('')

          return `${head}${tail}`
        }

        return `\n${' '.repeat(indent + 2)}- ${inline(entry)}`
      })
      .join('')
  }

  if (isRecord(value)) {
    const entries = Object.entries(value)

    if (!entries.length) {
      return ' {}'
    }

    return entries
      .map(
        ([key, entry]) =>
          `\n${' '.repeat(indent + 2)}${keyText(key)}:${emitValue(entry, indent + 2)}`,
      )
      .join('')
  }

  return ` ${inline(value)}`
}

export const emitFrontmatter = (entries: [string, unknown][]): string =>
  entries.map(([key, value]) => `${keyText(key)}:${emitValue(value, 0)}`).join('\n')
