import type { WorkspaceRoot } from './chat.js'
import { parse, type ParseError } from 'jsonc-parser'
import { randomUUID } from 'node:crypto'
import { realpathSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isRecord } from '../core/guards.js'
import { localConnectionId } from '../workspace/connections.js'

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
  if (!isRecord(entry) || typeof entry.path !== 'string' || !entry.path.trim()) {
    return undefined
  }

  const name = typeof entry.name === 'string' ? entry.name.trim() : ''
  const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : randomUUID()
  const connectionId =
    typeof entry.connectionId === 'string' && entry.connectionId.trim()
      ? entry.connectionId.trim()
      : localConnectionId

  return { id, connectionId, path: entry.path.trim(), name: name || null }
}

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
    const errors: ParseError[] = []
    // VS Code writes .code-workspace as JSONC: comments and trailing commas are part of the format
    const parsed: unknown = parse(readFileSync(file, 'utf8'), errors, { allowTrailingComma: true })

    if (errors.length) {
      return null
    }

    const folders = isRecord(parsed) && Array.isArray(parsed.folders) ? parsed.folders : []

    return parseWorkspaceRoots(folders).map((root) => ({
      ...root,
      connectionId: localConnectionId,
      path: canonicalPath(resolve(dirname(file), root.path)),
    }))
  } catch {
    return null
  }
}
