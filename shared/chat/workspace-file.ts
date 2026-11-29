import type { WorkspaceRoot } from './chat.js'
import { realpathSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isRecord } from '../core/guards.js'

/**
 * `native` also resolves the 8.3 name and the real case on Windows, so one folder cannot become two
 * containers.
 */
export const canonicalPath = (value: string) => {
  const resolved = resolve(value)

  try {
    return realpathSync.native(resolved)
  } catch {
    // Still has to name something: a gone path shows as unavailable instead.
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

/** Older versions wrote this as a plain array of path strings. */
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
 * Each path resolves against the file's own directory. Null means unreadable or unparsable, which is not
 * the same as a file that lists none.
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
