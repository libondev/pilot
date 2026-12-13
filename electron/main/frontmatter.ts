import { parse } from 'yaml'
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
