import type { ConnectionId } from '../../shared/workspace/connections.js'
import { existsSync, statSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, posix } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { parseFrontmatter } from './frontmatter.js'
import { isMissingFsError, normalizeConnectionPath } from './workspace/locations.js'
import { workspaceBackend } from './workspace/registry.js'

/**
 * Every folder skills are read from, and what one of them offered. `/name`, the model's catalog and
 * the settings page all read this list, so a name resolves to one file per context.
 */

/** One skill folder's skill, once every folder has been read. */
export type ResolvedSkill = {
  name: string
  description: string
  /** The `SKILL.md` itself. */
  path: string
  /** The skill's own folder: a body's relative references resolve against it. */
  folder: string
  /** The folder the skill was read from: one skill's own when the user added it. */
  root: string
  disableModelInvocation: boolean
  /** The workspace whose folder offered it, or `null` when every workspace does. */
  workspace: { id: string; name: string } | null
  /** Set when a nearer folder already claims this name; that file is the one `/name` and the model get. */
  shadowedBy?: string
  /** The user added this skill's own folder rather than the app finding a folder to read. */
  added: boolean
  connectionId?: ConnectionId
}

/** One folder to read, nearest first within its context; the first folder to offer a name owns it. */
export type SkillSource = {
  path: string
  connectionId?: ConnectionId
  workspace?: { id: string; name: string }
  added?: boolean
}

/** True when this folder is a skill itself rather than a folder holding several. */
export const isSkillFolder = (path: string): boolean => {
  const folder = canonicalPath(path)
  const own = join(folder, 'SKILL.md')

  return existsSync(own) && statSync(own, { throwIfNoEntry: false })?.isFile() === true
}

type RawSkill = {
  name: string
  description: string
  filePath: string
  baseDir: string
  disableModelInvocation: boolean
}

const resolvedRow = (
  skill: RawSkill,
  source: SkillSource,
  connectionId: ConnectionId,
  path: string,
  folder: string,
  root: string,
  winner: string | undefined,
): ResolvedSkill => ({
  name: skill.name,
  description: skill.description,
  path,
  folder,
  root,
  disableModelInvocation: skill.disableModelInvocation,
  workspace: source.workspace ?? null,
  added: source.added === true,
  connectionId,
  ...(winner === undefined ? {} : { shadowedBy: winner }),
})

const parseSkill = (
  filePath: string,
  raw: string,
  dir: string,
  folderName: string,
): RawSkill | null => {
  let frontmatter: Record<string, unknown>

  try {
    frontmatter = parseFrontmatter<Record<string, unknown>>(raw).frontmatter
  } catch {
    return null
  }

  const description = frontmatter.description

  if (typeof description !== 'string' || !description.trim()) {
    return null
  }

  const declared = typeof frontmatter.name === 'string' ? frontmatter.name : ''
  const name = declared || folderName

  if (!name) {
    return null
  }

  return {
    name,
    description,
    filePath,
    baseDir: dir,
    disableModelInvocation: frontmatter['disable-model-invocation'] === true,
  }
}

const parseRemoteSkill = (filePath: string, raw: string): RawSkill | null => {
  const dir = posix.dirname(filePath)

  return parseSkill(filePath, raw, dir, posix.basename(dir))
}

const parseLocalSkill = (filePath: string, raw: string): RawSkill | null => {
  const dir = dirname(filePath)

  return parseSkill(filePath, raw, dir, basename(dir))
}

const maxSkillReads = 500

/** Local folders use the same walk as a remote one, through node's async file reads. */
const localSkillList = async (sourcePath: string): Promise<RawSkill[]> => {
  let reads = 0
  const items: RawSkill[] = []
  const seen = new Set<string>()

  const add = (skill: RawSkill | null) => {
    if (skill && !seen.has(skill.name)) {
      seen.add(skill.name)
      items.push(skill)
    }
  }

  const readSkillFile = async (filePath: string): Promise<RawSkill | null> => {
    if (reads >= maxSkillReads) {
      return null
    }

    reads += 1

    try {
      return parseLocalSkill(filePath, await readFile(filePath, 'utf8'))
    } catch {
      return null
    }
  }

  const walk = async (dir: string, includeRootFiles: boolean): Promise<void> => {
    let entries

    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }

    if (entries.some((entry) => entry.name === 'SKILL.md' && !entry.isDirectory())) {
      add(await readSkillFile(join(dir, 'SKILL.md')))
      return
    }

    if (includeRootFiles) {
      const files = entries
        .filter(
          (entry) =>
            !entry.isDirectory() && !entry.name.startsWith('.') && entry.name.endsWith('.md'),
        )
        .map((entry) => entry.name)
        .sort()

      for (const name of files) {
        if (reads >= maxSkillReads) {
          break
        }

        add(await readSkillFile(join(dir, name)))
      }
    }

    const dirs = entries
      .filter((entry) => !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .map((entry) => entry.name)
      .sort()

    for (const name of dirs) {
      if (reads >= maxSkillReads) {
        break
      }

      try {
        if ((await stat(join(dir, name))).isDirectory()) {
          await walk(join(dir, name), false)
        }
      } catch {
        // A vanished or unreadable entry contributes nothing
      }
    }
  }

  await walk(sourcePath, true)

  return items
}

const remoteSkillFile = async (connectionId: ConnectionId, path: string) => {
  try {
    const content = await workspaceBackend(connectionId).fs.readFile(
      { connectionId, path },
      { maxBytes: 4 * 1024 * 1024 },
    )

    return content.toString('utf8')
  } catch (error) {
    if (isMissingFsError(error)) {
      return null
    }

    throw error
  }
}

const remoteSkillList = async (
  connectionId: ConnectionId,
  sourcePath: string,
): Promise<RawSkill[]> => {
  const backend = workspaceBackend(connectionId)
  const normalized = posix.normalize(sourcePath)
  let info

  try {
    info = await backend.fs.stat({ connectionId, path: normalized })
  } catch (error) {
    if (isMissingFsError(error)) {
      return []
    }

    throw error
  }

  if (info.type !== 'dir') {
    return []
  }

  const maxReads = 500
  type SkillRead = { skill: RawSkill; read: number }
  type WalkResult = { items: SkillRead[]; reads: number }

  const readSkillFile = async (filePath: string, ordinal: number): Promise<SkillRead | null> => {
    const raw = await remoteSkillFile(connectionId, filePath)

    if (raw === null) {
      return null
    }

    const skill = parseRemoteSkill(filePath, raw)

    return skill ? { skill, read: ordinal } : null
  }

  const walk = async (
    dir: string,
    includeRootFiles: boolean,
    budget: number,
  ): Promise<WalkResult> => {
    if (budget <= 0) {
      return { items: [], reads: 0 }
    }

    let entries

    try {
      entries = await backend.fs.list({ connectionId, path: dir })
    } catch (error) {
      if (isMissingFsError(error)) {
        return { items: [], reads: 0 }
      }

      throw error
    }

    if (entries.some((entry) => entry.name === 'SKILL.md' && entry.type === 'file')) {
      const item = await readSkillFile(posix.join(dir, 'SKILL.md'), 1)

      return { items: item ? [item] : [], reads: 1 }
    }

    const items: SkillRead[] = []
    let consumed = 0

    if (includeRootFiles) {
      const files = entries
        .filter(
          (entry) =>
            entry.type === 'file' &&
            !entry.name.startsWith('.') &&
            entry.name.toLowerCase().endsWith('.md'),
        )
        .slice(0, budget)
      const base = consumed + 1
      consumed += files.length

      const read = await mapWithConcurrency(files, 8, (entry, index) =>
        readSkillFile(posix.join(dir, entry.name), base + index),
      )

      for (const item of read) {
        if (item) {
          items.push(item)
        }
      }
    }

    const remaining = budget - consumed
    const dirs = entries.filter(
      (entry) =>
        entry.type === 'dir' && !entry.name.startsWith('.') && entry.name !== 'node_modules',
    )

    if (remaining > 0 && dirs.length > 0) {
      const children = await mapWithConcurrency(dirs, 8, (entry) =>
        walk(posix.join(dir, entry.name), false, remaining),
      )
      let used = consumed

      for (const child of children) {
        const allowed = budget - used

        if (allowed <= 0) {
          break
        }

        if (child.reads <= allowed) {
          items.push(...child.items)
          used += child.reads
          continue
        }

        for (const item of child.items) {
          if (item.read <= allowed) {
            items.push(item)
          }
        }

        used = budget
        break
      }

      return { items, reads: used }
    }

    return { items, reads: consumed }
  }

  const result = await walk(normalized, true, maxReads)

  return result.items.map((item) => item.skill)
}

/**
 * Async discovery used by prompts and settings: each folder is read through its own connection.
 * Contexts resolve independently, so a workspace's skill never shadows another workspace's; a row
 * shared between contexts stays marked shadowed only when every context hides it.
 */
export const resolvedSkillsAsync = async (
  contexts: readonly (readonly SkillSource[])[],
): Promise<ResolvedSkill[]> => {
  const rows: ResolvedSkill[] = []
  const byKey = new Map<string, ResolvedSkill>()

  for (const sources of contexts) {
    const winners = new Map<string, string>()

    for (const source of sources) {
      const connectionId = source.connectionId ?? localConnectionId
      const local = isLocalConnectionId(connectionId)
      let skills: RawSkill[]

      if (local) {
        skills = await localSkillList(source.path)
      } else {
        skills = await remoteSkillList(connectionId, source.path)
      }

      const root = normalizeConnectionPath(connectionId, source.path)

      for (const skill of skills) {
        const path = normalizeConnectionPath(connectionId, skill.filePath)
        const winner = winners.get(skill.name)

        if (winner === path) {
          continue
        }

        if (winner === undefined) {
          winners.set(skill.name, path)
        }

        const key = `${skill.name}\u0000${path}`
        const existing = byKey.get(key)

        if (existing) {
          // Effective in any one context means it is not dead everywhere
          if (winner === undefined) {
            delete existing.shadowedBy
          }

          continue
        }

        const row = resolvedRow(
          skill,
          source,
          connectionId,
          path,
          normalizeConnectionPath(connectionId, skill.baseDir),
          root,
          winner,
        )

        byKey.set(key, row)
        rows.push(row)
      }
    }
  }

  return rows
}

/**
 * What moving a skill to the trash takes: a skill folder holds that skill alone, while a source root
 * may hold several, so a skill sitting at a root moves only its own file.
 */
export const skillTrashTarget = (skill: ResolvedSkill): string => {
  const connectionId = skill.connectionId ?? localConnectionId
  const folder = normalizeConnectionPath(connectionId, skill.folder)
  const root = normalizeConnectionPath(connectionId, skill.root)
  const path = normalizeConnectionPath(connectionId, skill.path)

  return /(^|[\\/])SKILL\.md$/i.test(path) && folder !== root ? folder : path
}
