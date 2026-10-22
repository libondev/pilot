import type { WorkspaceRoot } from './chat.js'
import { realpathSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isRecord } from '../core/guards.js'

/**
 * `native` also resolves the 8.3 name and the real case on Windows, so one folder cannot become two
 * containers depending on which of its paths was picked.
 */
export const canonicalPath = (value: string) => {
  const resolved = resolve(value)

  try {
    return realpathSync.native(resolved)
  } catch {
    // A path that is already gone still has to name something: it is shown as unavailable instead.
    return resolved
  }
}

const rootOf = (entry: unknown): WorkspaceRoot | undefined => {
  const value = typeof entry === 'string' ? { path: entry } : entry

  if (!isRecord(value) || typeof value.path !== 'string' || !value.path.trim()) {
    return undefined
  }

  const name = typeof value.name === 'string' ? value.name.trim() : ''

  return { path: value.path.trim(), name: name || null }
}

/** Reads stored roots, which older versions wrote as a plain array of path strings. */
export const parseWorkspaceRoots = (value: unknown): WorkspaceRoot[] => {
  const roots: WorkspaceRoot[] = []

  if (!Array.isArray(value)) {
    return roots
  }

  for (const entry of value) {
    const root = rootOf(entry)

    if (root) {
      roots.push(root)
    }
  }

  return roots
}

/**
 * The `folders` array of a workspace file, each path resolved against the file's own directory.
 * Null means the file cannot be read or parsed, which is not the same as a file that lists none.
 */
export const readWorkspaceRoots = (file: string): WorkspaceRoot[] | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const folders = isRecord(parsed) && Array.isArray(parsed.folders) ? parsed.folders : []

    return parseWorkspaceRoots(folders).map((root) => ({
      ...root,
      path: canonicalPath(resolve(dirname(file), root.path)),
    }))
  } catch {
    return null
  }
}
