import type { WorkspaceRoot } from '../../../../shared/chat/chat.js'
import { nameWorkspaceRoots, rootNamedBy } from '../../../../shared/chat/workspace-labels.js'
import { toPosixPath } from '../../../../shared/core/path-text.js'

/** A scheme names something not on this disk; a drive letter looks like one but is a path. */
const hasScheme = /^[a-z][\w+.-]*:/i
const isDrivePath = /^[a-z]:[\\/]/i
const isNetworkPath = /^\\\\[^\\/]+[\\/]/
const isPosixAbsolute = /^\/(?!\/)/

const withoutTrailing = (path: string) => path.replace(/[\\/]+$/, '')

/** The usual normaliser drops an empty first part, and the double slash is the network host. */
const normaliseNetwork = (path: string) =>
  `//${path
    .split(/[\\/]+/)
    .filter(Boolean)
    .join('/')}`

/** One spelling for the tab key and its title, so `./src/a.ts` and `src/a.ts` are one file; a leading
 * part is kept, which is how an absolute path survives untouched. */
const normalise = (path: string) =>
  toPosixPath(path)
    .split('/')
    .reduce<string[]>((parts, part) => {
      if (part === '.' || (part === '' && parts.length)) {
        return parts
      }

      return part === '..' && parts.length > 1 ? parts.slice(0, -1) : [...parts, part]
    }, [])
    .join('/')

/** A `file:` URL's path, empty for any other scheme. */
export const filePathOfUrl = (href: string): string => {
  if (!/^file:/i.test(href)) {
    return ''
  }

  try {
    const url = new URL(href)

    if (url.protocol !== 'file:') {
      return ''
    }

    const path = decodeURIComponent(url.pathname)

    if (url.host) {
      return `\\\\${url.host}${path.replaceAll('/', '\\')}`
    }

    return /^\/[a-z]:[\\/]/i.test(path) ? path.slice(1) : path
  } catch {
    return ''
  }
}

/** The href of an absolute path: a real link for the browser and the status bar, while the click
 * handler still sends it to the panel instead of navigating there. */
export const fileUrlOf = (path: string): string => {
  const network = /^[\\/]{2}([^\\/]+)[\\/](.*)$/.exec(path)

  if (network) {
    const [, host, rest] = network

    return `file://${host}/${rest.split(/[\\/]/).map(encodeURIComponent).join('/')}`
  }

  if (!/^(?:[a-z]:[\\/]|\/)/i.test(path)) {
    return ''
  }

  const normal = toPosixPath(path)
  const encoded = encodeURI(normal.startsWith('/') ? normal : `/${normal}`)

  return `file://${encoded.replaceAll('#', '%23').replaceAll('?', '%3F')}`
}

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

  if (isNetworkPath.test(value)) {
    return normaliseNetwork(value)
  }

  if (hasScheme.test(value)) {
    return ''
  }

  // A leading slash is the filesystem root where the roots are POSIX; on Windows it reads as a path
  // inside the workspace.
  if (isPosixAbsolute.test(value) && roots.some((root) => root.path.startsWith('/'))) {
    return normalise(value)
  }

  const path = toPosixPath(value)
  const spelledOut = roots.find((root) =>
    path.toLowerCase().startsWith(`${withoutTrailing(root.path).toLowerCase()}/`),
  )

  if (spelledOut) {
    return normalise(path)
  }

  const named = nameWorkspaceRoots(roots)
  const relative = path.replace(/^\/+/, '')
  const labelled = rootNamedBy(named, relative)
  const root = labelled?.root ?? named[0]

  // Nothing to resolve against: the path is opened as it stands and the panel reports it
  if (!root) {
    return normalise(path)
  }

  return normalise(`${withoutTrailing(root.path)}/${labelled ? labelled.rest.join('/') : relative}`)
}
