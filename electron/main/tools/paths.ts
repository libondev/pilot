import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { rootNamedBy } from '../../../shared/chat/workspace-labels.js'
import { gitBashDrivePath, toPosixPath } from '../../../shared/core/path-text.js'
import { isWindows } from '../../../shared/platform.js'

export type ResolvedPath = {
  path: string
  /** Workspace-relative prefix for tool results when a bare path landed in a multi-root folder. */
  note: string | null
}

const expandTilde = (value: string) => {
  if (value === '~') {
    return homedir()
  }

  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return join(homedir(), value.slice(2))
  }

  return value
}

/** Resolves symlinks along the deepest existing prefix so non-existent leaf targets stay anchored. */
const canonicalPath = (target: string) => {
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

/**
 * Resolves a model-supplied path against workspace roots: labels take precedence over bare paths,
 * and bare paths check the primary root first before falling back to other roots holding the file.
 */
export const createPathResolver =
  (roots: readonly NamedRoot[]) =>
  (input: string): ResolvedPath => {
    const value = input.trim()
    const primary = roots[0]
    const known = (path: string): ResolvedPath => ({ path, note: null })

    if (!value || value === '.') {
      return known(primary?.path ?? process.cwd())
    }

    // Git Bash writes /e/dir where Windows means E:\dir; checking the drive root settles ambiguity.
    if (isWindows) {
      const drive = gitBashDrivePath(value)

      if (drive && existsSync(drive.slice(0, 3))) {
        return known(drive)
      }
    }

    if (/^~([\\/]|$)/.test(value)) {
      return known(expandTilde(value))
    }

    if (isAbsolute(value)) {
      return known(value)
    }

    const named = rootNamedBy(roots, value)

    if (named) {
      return known(named.rest.length ? resolve(named.root.path, ...named.rest) : named.root.path)
    }

    const candidates = roots.map((root) => resolve(root.path, value))
    const hit = candidates.find((candidate) => existsSync(candidate)) ?? candidates[0] ?? value

    if (roots.length < 2) {
      return known(hit)
    }

    const root = roots.find((entry) => isInside(entry.path, hit))
    let note: string | null = null

    if (root) {
      const path = toPosixPath(relative(root.path, hit))
      note = `[${path ? `${root.label}/${path}` : root.label}]`
    }

    return { path: hit, note }
  }
