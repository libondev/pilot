import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { isRecord } from '../../shared/core/guards.js'

/**
 * The record the `skills` CLI keeps of what it installed, written here so the two tools recognise
 * each other's work: a skill this app downloads becomes one `npx skills update` maintains, and one
 * the CLI installed is not a stranger to a later update.
 *
 * Two files, because the CLI uses two. A global install is recorded in `~/.agents/.skill-lock.json`
 * (schema 3, keyed by skill name, carrying the GitHub tree hash of the folder); a workspace install
 * in the project's own `skills-lock.json` (schema 1, timestamp-free, carrying a hash of the folder
 * on disk) — the one meant to be committed. Neither is read by this app: a damaged file costs the
 * CLI its bookkeeping, not the user their skill, so every write here is best-effort.
 */

const globalLockVersion = 3
const projectLockVersion = 1
const projectLockFile = 'skills-lock.json'

type LockEntry = Record<string, unknown>

type LockFile = {
  version: number
  skills: Record<string, LockEntry>
  [key: string]: unknown
}

export type LockTarget = {
  /** The skill's name, which is the key both files use. */
  name: string
  /** The skill's folder inside the source, `/`-separated; empty for one at the repository root. */
  folder: string
  /** `owner/repo`. */
  repo: string
  /** The branch, tag or commit the files came from. */
  ref?: string
  /** Where the files were written on this machine. */
  dir: string
}

/** `$XDG_STATE_HOME/skills`, as the CLI honours it, or `~/.agents`. */
const globalLockFile = () => {
  const state = process.env.XDG_STATE_HOME?.trim()

  return state
    ? join(state, 'skills', '.skill-lock.json')
    : join(homedir(), '.agents', '.skill-lock.json')
}

/**
 * An existing file is kept only when it is a schema this app can extend: the CLI wipes anything
 * older rather than migrating, and writing into a newer schema would guess at fields it does not
 * know.
 */
const readLock = (file: string, version: number): LockFile => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf-8'))

    if (isRecord(parsed) && typeof parsed.version === 'number' && isRecord(parsed.skills)) {
      if (parsed.version >= version) {
        return {
          ...parsed,
          version: parsed.version,
          skills: parsed.skills as Record<string, LockEntry>,
        }
      }
    }
  } catch {
    // Absent, unreadable or not JSON: the same empty start the CLI gives itself
  }

  return { version, skills: {} }
}

/** Keys in name order, as the CLI writes them: two branches adding different skills then merge cleanly. */
const writeLock = (file: string, lock: LockFile) => {
  const skills = Object.fromEntries(
    Object.entries(lock.skills).sort(([left], [right]) => left.localeCompare(right)),
  )

  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ ...lock, skills }, null, 2), 'utf-8')
}

const skillPathOf = (folder: string) => (folder ? `${folder}/SKILL.md` : 'SKILL.md')

/** Files of a skill folder, read once each: the project lock hashes their contents, not their names. */
const readTree = (base: string, dir: string, files: Map<string, Buffer>) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)

    if (entry.isDirectory()) {
      if (entry.name !== '.git' && entry.name !== 'node_modules') {
        readTree(base, full, files)
      }
    } else if (entry.isFile()) {
      files.set(
        relative(base, full)
          .split(/[\\/]+/)
          .join('/'),
        readFileSync(full),
      )
    }
  }
}

/**
 * The CLI's `computedHash`: SHA-256 over every file's path followed by its bytes, in path order.
 * Reproduced exactly, because a different hash would make the CLI report the skill as modified.
 */
const folderHashOf = (dir: string) => {
  const files = new Map<string, Buffer>()

  readTree(dir, dir, files)

  const hash = createHash('sha256')

  for (const [path, body] of [...files].sort((left, right) => left[0].localeCompare(right[0]))) {
    hash.update(path)
    hash.update(body)
  }

  return hash.digest('hex')
}

const stamp = () => new Date().toISOString()

/** Records one install in the global lock. `folderHash` is the GitHub tree sha, `''` when unknown. */
export const recordGlobalInstall = (target: LockTarget & { folderHash?: string }) => {
  try {
    const file = globalLockFile()
    const lock = readLock(file, globalLockVersion)
    const previous = lock.skills[target.name]
    const now = stamp()
    const installedAt =
      isRecord(previous) && typeof previous.installedAt === 'string' ? previous.installedAt : now

    writeLock(file, {
      ...lock,
      skills: {
        ...lock.skills,
        [target.name]: {
          source: target.repo,
          sourceType: 'github',
          sourceUrl: `https://github.com/${target.repo}`,
          ...(target.ref ? { ref: target.ref } : {}),
          skillPath: skillPathOf(target.folder),
          skillFolderHash: target.folderHash ?? '',
          installedAt,
          updatedAt: now,
          installMode: 'copy',
        },
      },
    })
  } catch {
    // A skill on disk is worth more than its bookkeeping entry
  }
}

/** Records one install in the workspace's own lock, the file the CLI expects to be committed. */
export const recordProjectInstall = (root: string, target: LockTarget) => {
  try {
    const file = join(root, projectLockFile)
    const lock = readLock(file, projectLockVersion)

    writeLock(file, {
      ...lock,
      skills: {
        ...lock.skills,
        [target.name]: {
          source: target.repo,
          sourceType: 'github',
          sourceUrl: `https://github.com/${target.repo}`,
          ...(target.ref ? { ref: target.ref } : {}),
          skillPath: skillPathOf(target.folder),
          computedHash: folderHashOf(target.dir),
          installMode: 'copy',
        },
      },
    })
  } catch {
    // Same reason as above: the presence of the file, not the lock, is what the user asked for
  }
}
