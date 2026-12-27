import type { WorkspaceRoot } from '../../../../shared/chat/chat.js'
import type { ConnectionId } from '../../../../shared/workspace/connections.js'
import { nameWorkspaceRoots, rootNamedBy } from '../../../../shared/chat/workspace-labels.js'
import {
  isAbsolutePath,
  isDrivePath,
  isUncPath,
  pathSegmentsOf,
  stripTrailingSeparators,
  toPosixPath,
} from '../../../../shared/core/path-text.js'
import { isLocalConnectionId } from '../../../../shared/workspace/connections.js'

/** A scheme names something not on this disk; a drive letter looks like one but is a path. */
const hasScheme = /^[a-z][\w+.-]*:/i
const isPosixAbsolute = /^\/(?!\/)/

/** The usual normaliser drops an empty first part, and the double slash is the network host. */
const normaliseNetwork = (path: string) => `//${pathSegmentsOf(path).join('/')}`

/** A location is part of a citation, not of the file: `src/a.ts:42` opens `src/a.ts`. */
const location = /:(\d+)(?::(\d+))?$/
const hashLocationPattern = /#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i

/** A drive path an answer wrote with a leading slash is still that drive: `/E:/dir` is `E:/dir`, not
 * a path inside the workspace. */
const strayLeadingSlash = /^\/([a-z]:[\\/])/i

type FileLocation = { line?: number; column?: number }

/** Splits a citation's `:line[:column]` off the path. */
const splitLocation = (value: string): { path: string } & FileLocation => {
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

const remoteConnectionOf = (connectionId?: ConnectionId): ConnectionId | undefined =>
  connectionId && !isLocalConnectionId(connectionId) ? connectionId : undefined

const matchingPosixRootOf = (
  path: string,
  roots: readonly WorkspaceRoot[],
): WorkspaceRoot | undefined => {
  let best: WorkspaceRoot | undefined

  for (const root of roots) {
    if (!root.path.startsWith('/')) {
      continue
    }

    const base = stripTrailingSeparators(root.path) || '/'
    const inside =
      base === '/' ? path.startsWith('/') : path === base || path.startsWith(`${base}/`)

    if (inside && (!best || base.length > (stripTrailingSeparators(best.path) || '/').length)) {
      best = root
    }
  }

  return best
}

const posixConnectionOf = (
  path: string,
  roots: readonly WorkspaceRoot[],
): ConnectionId | undefined => {
  const owner = matchingPosixRootOf(path, roots) ?? roots.find((root) => root.path.startsWith('/'))

  return remoteConnectionOf(owner?.connectionId)
}

/** Anchors a relative path to the root it is labelled with or the primary root; null for a URL, an
 * anchor or another scheme. */
const resolveTarget = (
  value: string,
  roots: readonly WorkspaceRoot[],
): { path: string; connectionId?: ConnectionId } | null => {
  if (!value || value.startsWith('#') || value.startsWith('//')) {
    return null
  }

  if (isDrivePath(value)) {
    return { path: normalise(value) }
  }

  if (isUncPath(value)) {
    return { path: normaliseNetwork(value) }
  }

  if (hasScheme.test(value)) {
    return null
  }

  // A leading slash is the filesystem root where the roots are POSIX; on Windows it reads as a path
  // inside the workspace.
  if (isPosixAbsolute.test(value) && roots.some((root) => root.path.startsWith('/'))) {
    const path = normalise(value)
    const connectionId = posixConnectionOf(path, roots)

    return connectionId ? { path, connectionId } : { path }
  }

  const path = toPosixPath(value)
  const spelledOut = roots.find((root) =>
    path.toLowerCase().startsWith(`${stripTrailingSeparators(root.path).toLowerCase()}/`),
  )

  if (spelledOut) {
    const resolved = normalise(path)
    const connectionId = remoteConnectionOf(spelledOut.connectionId)

    return connectionId ? { path: resolved, connectionId } : { path: resolved }
  }

  const named = nameWorkspaceRoots(roots)
  const relative = path.replace(/^\/+/, '')
  const labelled = rootNamedBy(named, relative)
  const root = labelled?.root ?? named[0]

  // Nothing to resolve against: the path is opened as it stands and the panel reports it
  if (!root) {
    return { path: normalise(path) }
  }

  const resolved = normalise(
    `${stripTrailingSeparators(root.path)}/${labelled ? labelled.rest.join('/') : relative}`,
  )
  const connectionId = remoteConnectionOf(root.connectionId)

  return connectionId ? { path: resolved, connectionId } : { path: resolved }
}

type FileTarget = { path: string; connectionId?: ConnectionId } & FileLocation

const withLocation = (
  target: { path: string; connectionId?: ConnectionId },
  location: FileLocation,
): FileTarget => {
  const result: FileTarget = { path: target.path }

  if (target.connectionId) {
    result.connectionId = target.connectionId
  }

  if (location.line !== undefined) {
    result.line = location.line

    if (location.column !== undefined) {
      result.column = location.column
    }
  }

  return result
}

const splitHashLocation = (value: string): { value: string } & FileLocation => {
  const match = hashLocationPattern.exec(value)

  if (!match) {
    return { value }
  }

  return {
    value: value.slice(0, match.index),
    line: Number(match[1]),
    ...(match[2] === undefined ? {} : { column: Number(match[2]) }),
  }
}

const hashLocationOfUrl = (href: string): FileLocation => {
  try {
    const hash = new URL(href).hash

    if (!hash) {
      return {}
    }

    const { line, column } = splitHashLocation(hash)

    return {
      ...(line === undefined ? {} : { line }),
      ...(column === undefined ? {} : { column }),
    }
  } catch {
    return {}
  }
}

/** Resolves a file link or a `file:` URL to a path without touching the disk. */
export const fileTargetOf = (href: string, roots: readonly WorkspaceRoot[]): FileTarget | null => {
  const address = filePathOfUrl(href)

  if (address) {
    const pathLocation = splitLocation(address)
    const hashLocation = hashLocationOfUrl(href)
    const connectionId = isPosixAbsolute.test(pathLocation.path)
      ? posixConnectionOf(pathLocation.path, roots)
      : undefined

    return withLocation(
      connectionId ? { path: pathLocation.path, connectionId } : { path: pathLocation.path },
      {
        line: pathLocation.line ?? hashLocation.line,
        column: pathLocation.column ?? hashLocation.column,
      },
    )
  }

  const { value, line: hashLine, column: hashColumn } = splitHashLocation(decodeHref(href.trim()))
  const { path: raw, line, column } = splitLocation(value)
  const target = resolveTarget(raw.replace(strayLeadingSlash, '$1'), roots)

  return target
    ? withLocation(target, {
        line: line ?? hashLine,
        column: column ?? hashColumn,
      })
    : null
}
