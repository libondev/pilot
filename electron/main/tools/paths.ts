import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import type {
  ConnectionId,
  PathContext,
  WorkspaceLocation,
} from '../../../shared/workspace/connections.js'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import { rootNamedBy } from '../../../shared/chat/workspace-labels.js'
import { gitBashDrivePath, toPosixPath } from '../../../shared/core/path-text.js'
import { isWindows } from '../../../shared/platform.js'
import { localConnectionId } from '../../../shared/workspace/connections.js'

export type ResolvedPath = {
  path: string
  location: WorkspaceLocation
  /** Workspace-relative prefix for tool results when a bare path landed in a multi-root folder. */
  note: string | null
}

export type ResolverOptions = {
  contextOf?: (connectionId: ConnectionId) => PathContext
  /** Host folders a remote workspace may read locally (registered skill folders). */
  hostRoots?: () => readonly string[]
}

const localContext = (): PathContext => ({ remote: false, home: homedir() })

const defaultContextOf = (connectionId: ConnectionId): PathContext =>
  connectionId === localConnectionId ? localContext() : { remote: true, home: null }

const expandTilde = (value: string) => {
  if (value === '~') {
    return homedir()
  }

  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return join(homedir(), value.slice(2))
  }

  return value
}

/** A Windows drive or UNC path: absolute on this machine, never on a POSIX remote connection. */
const isHostAbsolute = (value: string) => /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value)

/** Resolves symlinks along the deepest existing prefix so non-existent leaf targets stay anchored. */
export const canonicalPath = (target: string) => {
  const absolute = resolve(expandTilde(target))
  const trailing: string[] = []
  let current = absolute

  while (!existsSync(current)) {
    const parent = dirname(current)

    if (parent === current) {
      return absolute
    }

    trailing.unshift(relative(parent, current))
    current = parent
  }

  try {
    const real = realpathSync.native(current)

    return trailing.length ? join(real, ...trailing) : real
  } catch {
    return absolute
  }
}

export const isInside = (root: string, path: string) => {
  const rest = relative(canonicalPath(root), canonicalPath(path))

  return (
    rest === '' ||
    (rest !== '..' && !rest.startsWith('../') && !rest.startsWith('..\\') && !isAbsolute(rest))
  )
}

const isInsidePosix = (root: string, path: string) => {
  const rest = posix.relative(root, path)

  return rest === '' || (rest !== '..' && !rest.startsWith('../') && !posix.isAbsolute(rest))
}

export const isInsideConnection = (
  connectionId: ConnectionId,
  root: string,
  path: string,
  options: ResolverOptions = {},
): boolean => {
  const context = (options.contextOf ?? defaultContextOf)(connectionId)

  return context.remote ? isInsidePosix(root, path) : isInside(root, path)
}

/**
 * Resolves a model-supplied path against workspace roots: labels take precedence over bare paths,
 * and bare paths check the primary root first before falling back to other roots holding the file.
 * Remote connections use POSIX rules and never pass through host path normalization.
 */
export const createPathResolver =
  (roots: readonly NamedRoot[], options: ResolverOptions = {}) =>
  (input: string): ResolvedPath => {
    const contextOf = options.contextOf ?? defaultContextOf
    const hostRoots = options.hostRoots
    const value = input.trim()
    const primary = roots[0]
    const primaryConnectionId = primary?.connectionId ?? localConnectionId
    const primaryContext = contextOf(primaryConnectionId)
    const known = (connectionId: ConnectionId, path: string): ResolvedPath => ({
      path,
      location: { connectionId, path },
      note: null,
    })

    if (!value || value === '.') {
      return known(primaryConnectionId, primary?.path ?? process.cwd())
    }

    // Git Bash writes /e/dir where Windows means E:\dir; checking the drive root settles ambiguity.
    if (isWindows && !primaryContext.remote) {
      const drive = gitBashDrivePath(value)

      if (drive && existsSync(drive.slice(0, 3))) {
        return known(localConnectionId, drive)
      }
    }

    if (primaryContext.remote && isHostAbsolute(value)) {
      const target = isWindows ? canonicalPath(value) : value
      const roots = hostRoots?.() ?? []

      if (isWindows && roots.some((root) => isInside(root, target))) {
        return known(localConnectionId, target)
      }

      throw new Error(
        `"${value}" is not a path on the workspace's remote connection. On this computer only registered skill folders can be read from a remote workspace.`,
      )
    }

    if (/^~([\\/]|$)/.test(value)) {
      if (primaryContext.remote) {
        const home = primaryContext.home

        if (!home) {
          throw new Error('Cannot expand "~" because the remote home directory is not known yet.')
        }

        const rest = value.slice(1).replace(/^[\\/]+/, '')

        return known(primaryConnectionId, rest ? posix.join(home, rest) : home)
      }

      return known(localConnectionId, expandTilde(value))
    }

    if (primaryContext.remote) {
      if (posix.isAbsolute(value)) {
        return known(primaryConnectionId, value)
      }
    } else if (isAbsolute(value)) {
      return known(localConnectionId, value)
    }

    const named = rootNamedBy(roots, value)

    if (named) {
      const context = contextOf(named.root.connectionId)
      const path = named.rest.length
        ? context.remote
          ? posix.resolve(named.root.path, ...named.rest)
          : resolve(named.root.path, ...named.rest)
        : named.root.path

      return known(named.root.connectionId, path)
    }

    const candidates = roots.map((root) => {
      const context = contextOf(root.connectionId)
      const path = context.remote ? posix.resolve(root.path, value) : resolve(root.path, value)

      return { root, context, path }
    })

    const hit =
      candidates.find((candidate) => !candidate.context.remote && existsSync(candidate.path)) ??
      candidates[0]

    if (!hit) {
      return known(localConnectionId, value)
    }

    if (roots.length < 2) {
      return known(hit.root.connectionId, hit.path)
    }

    const root = candidates.find((candidate) =>
      candidate.context.remote
        ? isInsidePosix(candidate.root.path, hit.path)
        : isInside(candidate.root.path, hit.path),
    )
    let note: string | null = null

    if (root) {
      const rel = root.context.remote
        ? posix.relative(root.root.path, hit.path)
        : toPosixPath(relative(root.root.path, hit.path))
      note = `[${rel ? `${root.root.label}/${rel}` : root.root.label}]`
    }

    return { ...known(hit.root.connectionId, hit.path), note }
  }
