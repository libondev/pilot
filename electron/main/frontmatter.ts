import { parse } from 'yaml'
import { normalizeLineEndings, stripBom } from '../../shared/core/text-format.js'

/** Parses YAML frontmatter without importing the heavy `@earendil-works/pi-coding-agent` barrel. */
export const parseFrontmatter = <T extends Record<string, unknown> = Record<string, unknown>>(
  content: string,
): { frontmatter: T; body: string } => {
  const normalized = normalizeLineEndings(stripBom(content))

  if (!normalized.startsWith('---')) {
    return { frontmatter: {} as T, body: normalized }
  }

  const endIndex = normalized.indexOf('\n---', 3)

  if (endIndex === -1) {
    return { frontmatter: {} as T, body: normalized }
  }

  const parsed = parse(normalized.slice(4, endIndex))

  return {
    frontmatter: (parsed ?? {}) as T,
    body: normalized.slice(endIndex + 4).trim(),
  }
}
