import type { ConnectionId } from '../../shared/workspace/connections.js'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { localConnectionId } from '../../shared/workspace/connections.js'
import { parseFrontmatter } from './frontmatter.js'
import {
  addGatePath,
  basenameLocationPath,
  createGateCache,
  dirnameLocationPath,
  isMissingFsError,
  joinLocationPath,
  normalizeConnectionPath,
  readLocationText,
  statLocation,
  type GatePaths,
} from './workspace/locations.js'
import { RemoteError } from './workspace/protocol.js'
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

const parseSkillFile = (
  connectionId: ConnectionId,
  filePath: string,
  raw: string,
): RawSkill | null => {
  const dir = dirnameLocationPath(connectionId, filePath)

  return parseSkill(filePath, raw, dir, basenameLocationPath(connectionId, dir))
}

const maxSkillReads = 500

/** The skills one source yielded and every path the scan touched, so a later change invalidates it. */
type SkillScan = { skills: RawSkill[]; watchPaths: string[] }

const scanSkillSource = async (
  connectionId: ConnectionId,
  sourcePath: string,
): Promise<SkillScan> => {
  const backend = workspaceBackend(connectionId)
  const normalized = normalizeConnectionPath(connectionId, sourcePath)
  const watch = new Set<string>([normalized])
  const info = await statLocation({ connectionId, path: normalized })

  if (!info || info.type !== 'dir') {
    return { skills: [], watchPaths: [...watch] }
  }

  type SkillRead = { skill: RawSkill; read: number }
  type WalkResult = { items: SkillRead[]; reads: number }

  const readSkillFile = async (filePath: string, ordinal: number): Promise<SkillRead | null> => {
    watch.add(filePath)
    let raw: string | null

    try {
      raw = await readLocationText({ connectionId, path: filePath }, { maxBytes: 4 * 1024 * 1024 })
    } catch (error) {
      if (error instanceof RemoteError && error.code === 'unsupported') {
        return null
      }

      throw error
    }

    if (raw === null) {
      return null
    }

    const skill = parseSkillFile(connectionId, filePath, raw)

    return skill ? { skill, read: ordinal } : null
  }

  const walk = async (
    dir: string,
    includeRootFiles: boolean,
    budget: number,
  ): Promise<WalkResult> => {
    watch.add(dir)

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

    const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const skillEntry = sorted.find((entry) => entry.name === 'SKILL.md')

    if (skillEntry) {
      const skillPath = joinLocationPath(connectionId, dir, 'SKILL.md')
      const isFile =
        skillEntry.type === 'file' ||
        (skillEntry.type === 'symlink' &&
          (await statLocation({ connectionId, path: skillPath }))?.type === 'file')

      if (isFile) {
        const item = await readSkillFile(skillPath, 1)

        return { items: item ? [item] : [], reads: 1 }
      }
    }

    const visible = sorted.filter((entry) => !entry.name.startsWith('.'))
    const hasSymlink = visible.some((entry) => entry.type === 'symlink')
    const resolved = hasSymlink
      ? await mapWithConcurrency(visible, 8, async (entry) => {
          if (entry.type !== 'symlink') {
            return entry
          }

          const child = joinLocationPath(connectionId, dir, entry.name)
          const target = await statLocation({ connectionId, path: child })

          if (!target) {
            watch.add(child)
            return null
          }

          return { name: entry.name, type: target.type }
        })
      : visible

    const items: SkillRead[] = []
    let consumed = 0

    if (includeRootFiles) {
      const candidates = resolved.filter(
        (entry): entry is NonNullable<typeof entry> =>
          entry !== null && entry.type === 'file' && entry.name.toLowerCase().endsWith('.md'),
      )

      for (const entry of candidates) {
        watch.add(joinLocationPath(connectionId, dir, entry.name))
      }

      const files = candidates.slice(0, budget)
      const base = consumed + 1
      consumed += files.length

      const read = await mapWithConcurrency(files, 8, (entry, index) =>
        readSkillFile(joinLocationPath(connectionId, dir, entry.name), base + index),
      )

      for (const item of read) {
        if (item) {
          items.push(item)
        }
      }
    }

    const remaining = budget - consumed
    const dirs = resolved.filter(
      (entry): entry is NonNullable<typeof entry> =>
        entry !== null && entry.type === 'dir' && entry.name !== 'node_modules',
    )

    for (const entry of dirs) {
      watch.add(joinLocationPath(connectionId, dir, entry.name))
    }

    if (remaining > 0 && dirs.length > 0) {
      const children = await mapWithConcurrency(dirs, 8, (entry) =>
        walk(joinLocationPath(connectionId, dir, entry.name), false, remaining),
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

  const result = await walk(normalized, true, maxSkillReads)
  const skills: RawSkill[] = []
  const seen = new Set<string>()

  for (const item of result.items) {
    if (!seen.has(item.skill.name)) {
      seen.add(item.skill.name)
      skills.push(item.skill)
    }
  }

  return { skills, watchPaths: [...watch] }
}

const catalogs = createGateCache<RawSkill[]>({
  cap: 64,
  shouldInvalidate: (keys) => !keys || keys.some((key) => key.startsWith('skills.')),
})

const sourceKeyOf = (connectionId: ConnectionId, sourcePath: string) =>
  `${connectionId}\u0000${normalizeConnectionPath(connectionId, sourcePath)}`

const loadCatalog = (connectionId: ConnectionId, sourcePath: string): Promise<RawSkill[]> =>
  catalogs.get(sourceKeyOf(connectionId, sourcePath), async () => {
    const scan = await scanSkillSource(connectionId, sourcePath)
    const gatePaths: GatePaths = new Map()

    for (const path of scan.watchPaths) {
      addGatePath(gatePaths, connectionId, path)
    }

    return { value: scan.skills, gatePaths }
  })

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
  const unique = new Map<string, { connectionId: ConnectionId; path: string }>()

  for (const sources of contexts) {
    for (const source of sources) {
      const connectionId = source.connectionId ?? localConnectionId
      const key = sourceKeyOf(connectionId, source.path)

      if (!unique.has(key)) {
        unique.set(key, { connectionId, path: source.path })
      }
    }
  }

  const entries = [...unique]
  const lists = await mapWithConcurrency(entries, 8, ([, entry]) =>
    loadCatalog(entry.connectionId, entry.path),
  )
  const loaded = new Map(entries.map(([key], index) => [key, lists[index]!] as const))

  for (const sources of contexts) {
    const winners = new Map<string, string>()

    for (const source of sources) {
      const connectionId = source.connectionId ?? localConnectionId
      const skills = loaded.get(sourceKeyOf(connectionId, source.path)) ?? []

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
