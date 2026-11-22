import type { WorkspaceRoot } from '../../../../shared/chat/chat.js'

/** A scheme names something not on this disk; a drive letter looks like one but is a path. */
const hasScheme = /^[a-z][\w+.-]*:/i
const isDrivePath = /^[a-z]:[\\/]/i

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path

const withoutTrailing = (path: string) => path.replace(/[\\/]+$/, '')

/** The label a prompt addresses a root by, which is what an answer may prefix a path with. */
const labelOf = (root: WorkspaceRoot) => (root.name?.trim() || baseName(root.path)).toLowerCase()

/** One spelling for the tab key and its title, so `./src/a.ts` and `src/a.ts` are one file; a leading
 * part is kept, which is how an absolute path survives untouched. */
const normalise = (path: string) =>
  path
    .replaceAll('\\', '/')
    .split('/')
    .reduce<string[]>((parts, part) => {
      if (part === '.' || (part === '' && parts.length)) {
        return parts
      }

      return part === '..' && parts.length > 1 ? parts.slice(0, -1) : [...parts, part]
    }, [])
    .join('/')

/** The file a link points at, empty for anything that is not a path — a URL, an anchor, a scheme. An
 * answer may prefix a path with a root's label (`frontend/src/app.ts`), so the label is tried first
 * and the container's first root is the fallback. */
export const linkFilePath = (href: string, roots: readonly WorkspaceRoot[]): string => {
  const value = href.trim()

  if (!value || value.startsWith('#') || value.startsWith('//')) {
    return ''
  }

  if (isDrivePath.test(value)) {
    return normalise(value)
  }

  if (hasScheme.test(value)) {
    return ''
  }

  const path = value.replaceAll('\\', '/')
  const spelledOut = roots.find((root) =>
    path.toLowerCase().startsWith(`${withoutTrailing(root.path).toLowerCase()}/`),
  )

  if (spelledOut) {
    return normalise(path)
  }

  const relative = path.replace(/^\/+/, '')
  const [head, ...rest] = relative.split('/')
  const labelled = roots.filter((root) => labelOf(root) === head.toLowerCase())
  const root = labelled.length === 1 ? labelled[0] : roots[0]

  // Nothing to resolve against: the path is opened as it stands and the panel reports it
  if (!root) {
    return normalise(path)
  }

  return normalise(
    `${withoutTrailing(root.path)}/${labelled.length === 1 ? rest.join('/') : relative}`,
  )
}
