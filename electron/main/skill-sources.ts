import type { ConnectionId } from '../../shared/workspace/connections.js'
import type { Skill } from '@earendil-works/pi-coding-agent'
import { loadSkills } from '@earendil-works/pi-coding-agent'
import { existsSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { parseFrontmatter } from './frontmatter.js'
import { isMissingFsError } from './workspace/locations.js'
import { workspaceBackend } from './workspace/registry.js'

/**
 * Every folder skills are read from, and what one of them offered. `/name`, the model's catalog and
 * the settings page all read this list, so a name resolves to one file everywhere.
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

/** One folder to read, nearest first; the first folder to offer a name owns it. */
export type SkillSource = {
  path: string
  connectionId?: ConnectionId
  workspace?: { id: string; name: string }
  added?: boolean
}

/** A folder that cannot be read contributes nothing rather than hiding the ones below it. */
const readFolder = (path: string): Skill[] => {
  try {
    return loadSkills({
      cwd: path,
      agentDir: path,
      skillPaths: [path],
      includeDefaults: false,
    }).skills
  } catch {
    return []
  }
}

/** True when this folder is a skill itself rather than a folder holding several. */
export const isSkillFolder = (path: string): boolean => {
  const folder = canonicalPath(path)
  const own = join(folder, 'SKILL.md')

  return existsSync(own) && statSync(own, { throwIfNoEntry: false })?.isFile() === true
}

export const resolvedSkills = (sources: readonly SkillSource[]): ResolvedSkill[] => {
  const rows: ResolvedSkill[] = []
  const winners = new Map<string, string>()

  for (const source of sources) {
    if (!existsSync(source.path)) {
      continue
    }

    for (const skill of readFolder(source.path)) {
      const path = canonicalPath(skill.filePath)
      const winner = winners.get(skill.name)

      // One file reached twice (an added folder that is also a default one) is still one skill
      if (winner === path) {
        continue
      }

      rows.push({
        name: skill.name,
        description: skill.description,
        path,
        folder: skill.baseDir,
        root: canonicalPath(source.path),
        disableModelInvocation: skill.disableModelInvocation,
        workspace: source.workspace ?? null,
        added: source.added === true,
        connectionId: localConnectionId,
        ...(winner === undefined ? {} : { shadowedBy: winner }),
      })

      if (winner === undefined) {
        winners.set(skill.name, path)
      }
    }
  }

  return rows
}

type RawSkill = {
  name: string
  description: string
  filePath: string
  baseDir: string
  disableModelInvocation: boolean
}

const parseRemoteSkill = (filePath: string, raw: string): RawSkill | null => {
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

  const dir = posix.dirname(filePath)
  const declared = typeof frontmatter.name === 'string' ? frontmatter.name : ''
  const name = declared || posix.basename(dir)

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

  const skills: RawSkill[] = []
  let reads = 0
  const maxReads = 500

  const walk = async (dir: string, includeRootFiles: boolean) => {
    if (reads >= maxReads) {
      return
    }

    let entries

    try {
      entries = await backend.fs.list({ connectionId, path: dir })
    } catch (error) {
      if (isMissingFsError(error)) {
        return
      }

      throw error
    }

    if (entries.some((entry) => entry.name === 'SKILL.md' && entry.type === 'file')) {
      reads += 1
      const filePath = posix.join(dir, 'SKILL.md')
      const raw = await remoteSkillFile(connectionId, filePath)

      if (raw !== null) {
        const skill = parseRemoteSkill(filePath, raw)

        if (skill) {
          skills.push(skill)
        }
      }

      return
    }

    if (includeRootFiles) {
      for (const entry of entries) {
        if (reads >= maxReads) {
          return
        }

        if (
          entry.type !== 'file' ||
          entry.name.startsWith('.') ||
          !entry.name.toLowerCase().endsWith('.md')
        ) {
          continue
        }

        reads += 1
        const filePath = posix.join(dir, entry.name)
        const raw = await remoteSkillFile(connectionId, filePath)

        if (raw !== null) {
          const skill = parseRemoteSkill(filePath, raw)

          if (skill) {
            skills.push(skill)
          }
        }
      }
    }

    for (const entry of entries) {
      if (entry.type !== 'dir' || entry.name.startsWith('.') || entry.name === 'node_modules') {
        continue
      }

      await walk(posix.join(dir, entry.name), false)
    }
  }

  await walk(normalized, true)

  return skills
}

/** Async discovery used by prompts and settings: each folder is read through its own connection. */
export const resolvedSkillsAsync = async (
  sources: readonly SkillSource[],
): Promise<ResolvedSkill[]> => {
  const rows: ResolvedSkill[] = []
  const winners = new Map<string, string>()
  const seenPaths = new Set<string>()

  for (const source of sources) {
    const connectionId = source.connectionId ?? localConnectionId
    const local = isLocalConnectionId(connectionId)
    let skills: RawSkill[]

    if (local) {
      if (!existsSync(source.path)) {
        continue
      }

      skills = readFolder(source.path).map((skill) => ({
        name: skill.name,
        description: skill.description,
        filePath: skill.filePath,
        baseDir: skill.baseDir,
        disableModelInvocation: skill.disableModelInvocation,
      }))
    } else {
      skills = await remoteSkillList(connectionId, source.path)
    }

    const root = local ? canonicalPath(source.path) : posix.normalize(source.path)

    for (const skill of skills) {
      const path = local ? canonicalPath(skill.filePath) : posix.normalize(skill.filePath)
      const winner = winners.get(skill.name)

      if (winner === path || seenPaths.has(`${skill.name}\u0000${path}`)) {
        continue
      }

      seenPaths.add(`${skill.name}\u0000${path}`)

      rows.push({
        name: skill.name,
        description: skill.description,
        path,
        folder: local ? canonicalPath(skill.baseDir) : posix.normalize(skill.baseDir),
        root,
        disableModelInvocation: skill.disableModelInvocation,
        workspace: source.workspace ?? null,
        added: source.added === true,
        connectionId,
        ...(winner === undefined ? {} : { shadowedBy: winner }),
      })

      if (winner === undefined) {
        winners.set(skill.name, path)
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
  const local = isLocalConnectionId(skill.connectionId ?? localConnectionId)
  const folder = local ? canonicalPath(skill.folder) : posix.normalize(skill.folder)
  const root = local ? canonicalPath(skill.root) : posix.normalize(skill.root)
  const path = local ? canonicalPath(skill.path) : posix.normalize(skill.path)

  return /(^|[\\/])SKILL\.md$/i.test(path) && folder !== root ? folder : path
}
