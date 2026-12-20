import type { WorkspaceRoot } from '../../../../shared/chat/chat.js'
import { nameWorkspaceRoots, rootNamedBy } from '../../../../shared/chat/workspace-labels.js'
import {
  isAbsolutePath,
  isDrivePath,
  isUncPath,
  pathSegmentsOf,
  stripTrailingSeparators,
  toPosixPath,
} from '../../../../shared/core/path-text.js'

/** A scheme names something not on this disk; a drive letter looks like one but is a path. */
const hasScheme = /^[a-z][\w+.-]*:/i
const isPosixAbsolute = /^\/(?!\/)/

/** The usual normaliser drops an empty first part, and the double slash is the network host. */
const normaliseNetwork = (path: string) => `//${pathSegmentsOf(path).join('/')}`

/** A location is part of a citation, not of the file: `src/a.ts:42` opens `src/a.ts`. */
const location = /:(\d+)(?::(\d+))?$/

/** A drive path an answer wrote with a leading slash is still that drive: `/E:/dir` is `E:/dir`, not
 * a path inside the workspace. */
const strayLeadingSlash = /^\/([a-z]:[\\/])/i

export type FileLocation = { line?: number; column?: number }

/** Splits a citation's `:line[:column]` off the path. */
export const splitLocation = (value: string): { path: string } & FileLocation => {
  const match = location.exec(value)

  if (!match) {
    return { path: value }
  }

  const path = value.slice(0, match.index)

  return match[2] === undefined
    ? { path, line: Number(match[1]) }
    : { path, line: Number(match[1]), column: Number(match[2]) }
}

/** Markdown parsers percent-encode spaces and backslashes in link targets before we see them. */
const decodeHref = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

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

  if (!isAbsolutePath(path)) {
    return ''
  }

  const normal = toPosixPath(path)
  const encoded = encodeURI(normal.startsWith('/') ? normal : `/${normal}`)

  return `file://${encoded.replaceAll('#', '%23').replaceAll('?', '%3F')}`
}

/** Anchors a relative path to the root it is labelled with or the primary root; empty for a URL, an
 * anchor or another scheme. */
const resolvePath = (value: string, roots: readonly WorkspaceRoot[]): string => {
  if (!value || value.startsWith('#') || value.startsWith('//')) {
    return ''
  }

  if (isDrivePath(value)) {
    return normalise(value)
  }

  if (isUncPath(value)) {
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
    path.toLowerCase().startsWith(`${stripTrailingSeparators(root.path).toLowerCase()}/`),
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

  return normalise(
    `${stripTrailingSeparators(root.path)}/${labelled ? labelled.rest.join('/') : relative}`,
  )
}

export type FileTarget = { path: string } & FileLocation

const withLocation = (path: string, location: FileLocation): FileTarget =>
  location.line === undefined
    ? { path }
    : location.column === undefined
      ? { path, line: location.line }
      : { path, line: location.line, column: location.column }

export const linkFilePath = (href: string, roots: readonly WorkspaceRoot[]): string => {
  const { path } = splitLocation(decodeHref(href.trim()))

  return resolvePath(path.replace(strayLeadingSlash, '$1'), roots)
}

/** Resolves a file link or a `file:` URL to a path without touching the disk. */
export const fileTargetOf = (href: string, roots: readonly WorkspaceRoot[]): FileTarget | null => {
  const address = filePathOfUrl(href)

  if (address) {
    const { path, line, column } = splitLocation(address)

    return withLocation(path, { line, column })
  }

  const { path: raw, line, column } = splitLocation(decodeHref(href.trim()))
  const path = resolvePath(raw.replace(strayLeadingSlash, '$1'), roots)

  return path ? withLocation(path, { line, column }) : null
}
