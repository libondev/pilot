import { fnv1a } from './hash.js'
import { pathSegmentsOf } from './path-text.js'

/** The last path segment, for a label; both separator families count. A trailing separator names
 * the folder before it, not an empty name. */
export const fileNameOf = (path: string) => pathSegmentsOf(path).pop() ?? path

const entityIdPattern = /^[A-Za-z0-9_-]{1,64}$/

export const isEntityId = (value: unknown): value is string =>
  typeof value === 'string' && entityIdPattern.test(value)

const entitySlug = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)

/** File stem plus a path digest, so identically named files across folders keep distinct ids. */
export const fallbackEntityId = (path: string, fallback: string): string => {
  const stem = fileNameOf(path).replace(/\.md$/i, '')
  const hash = fnv1a(path)

  return `${entitySlug(stem) || fallback}-${hash.toString(16).padStart(8, '0').slice(0, 8)}`
}
