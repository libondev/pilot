import type { MentionFile } from '../../shared/chat/file-mention.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fuzzyMatch } from '../../shared/chat/fuzzy.js'
import { usageBoost } from './mention-usage.js'

/**
 * The index behind `@`. A git folder is read from `git ls-files`, so tracked and untracked-but-not-
 * ignored files come back in one call and the project's own ignore rules are respected; anything
 * else is walked. Folders join the index for free: every ancestor of a file is one, so mentioning a
 * directory needs no second walk. The result is cached for a moment, because a mention filters an
 * array on every keystroke.
 */

// Almost every keystroke filters, but a file created a second ago should still show up
const INDEX_TTL = 1000
const MAX_FILES = 5000
const MAX_DEPTH = 12
const MAX_RESULTS = 50
const MAX_GIT_FILES = 100_000
const GIT_TIMEOUT = 10_000
const YIELD_EVERY = 64

// Anything a build, a dependency manager or a home directory's own furniture writes: large,
// generated, and never worth mentioning. Only the walk needs this: git already knows what to ignore.
export const SKIP_DIRS = new Set([
  '.android',
  '.bun',
  '.cargo',
  '.cache',
  '.conda',
  '.deno',
  '.docker',
  '.git',
  '.gradle',
  '.local',
  '.m2',
  '.next',
  '.npm',
  '.nuget',
  '.nuxt',
  '.pnpm-store',
  '.rustup',
  '.turbo',
  '.venv',
  '.vscode',
  '.yarn',
  'AppData',
  'Application Data',
  'Library',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'scoop',
  'target',
  'venv',
])

/** A file or folder as the index holds it; `abs` is what the usage record keys on. */
type Entry = MentionFile & { abs?: string }

type Index = { at: number; entries: Entry[] }

const indexes = new Map<string, Index>()
// A second request while the first read is still running waits for it instead of reading again
const running = new Map<string, Promise<Entry[]>>()

const keyOf = (roots: readonly NamedRoot[]) =>
  roots.map((root) => `${root.label}\u0000${root.path}`).join('\u0001')

/** What git knows about `dir`: tracked files plus untracked ones no ignore rule covers. */
export const listWithGit = (dir: string): Promise<string[] | null> =>
  new Promise((resolve) => {
    execFile(
      'git',
      ['-C', dir, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'],
      { timeout: GIT_TIMEOUT, maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        resolve(error ? null : stdout.split('\0').filter(Boolean))
      },
    )
  })

const fromGit = (root: NamedRoot, paths: readonly string[], prefixed: boolean): Entry[] =>
  paths.slice(0, MAX_GIT_FILES).map((path) => ({
    path: prefixed ? `${root.label}/${path}` : path,
    name: path.slice(path.lastIndexOf('/') + 1),
    dir: false,
    abs: join(root.path, path),
  }))

/** Breadth first, so the cap cuts the deepest part of a tree rather than one unlucky branch. */
const walkRoot = async (root: NamedRoot, prefixed: boolean): Promise<Entry[]> => {
  const files: Entry[] = []
  const queue = [{ dir: root.path, depth: 0 }]

  for (let cursor = 0; cursor < queue.length && files.length < MAX_FILES; cursor += 1) {
    const next = queue[cursor]

    if (!next) {
      break
    }

    if (cursor > 0 && cursor % YIELD_EVERY === 0) {
      await new Promise((resolve) => setImmediate(resolve))
    }

    let entries

    try {
      entries = readdirSync(next.dir, { withFileTypes: true })
    } catch {
      // An unreadable folder is not worth failing the whole index for
      continue
    }

    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        break
      }

      const absolute = join(next.dir, entry.name)

      if (entry.isDirectory()) {
        if (next.depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name)) {
          queue.push({ dir: absolute, depth: next.depth + 1 })
        }

        continue
      }

      if (!entry.isFile()) {
        continue
      }

      const path = relative(root.path, absolute)
        .split(/[\\/]+/)
        .join('/')

      files.push({
        path: prefixed ? `${root.label}/${path}` : path,
        name: entry.name,
        dir: false,
        abs: absolute,
      })
    }
  }

  return files
}

/**
 * Folders of the files that are there. The workspace root is not one of them: for a single folder a
 * path of `src/` is what the model resolves against it, and with several folders the label alone
 * would name the root rather than a folder inside it.
 */
const dirsOf = (files: readonly Entry[], prefixed: boolean): Entry[] => {
  const dirs = new Map<string, Entry>()
  const first = prefixed ? 2 : 1

  for (const file of files) {
    const parts = file.path.split('/')

    for (let depth = first; depth < parts.length; depth += 1) {
      const path = `${parts.slice(0, depth).join('/')}/`

      if (!dirs.has(path)) {
        dirs.set(path, { path, name: parts[depth - 1] ?? path, dir: true })
      }
    }
  }

  return [...dirs.values()]
}

const load = async (roots: readonly NamedRoot[]): Promise<Entry[]> => {
  const prefixed = roots.length > 1
  const perRoot = await Promise.all(
    roots.map(async (root) => {
      const listed = await listWithGit(root.path)

      return listed ? fromGit(root, listed, prefixed) : walkRoot(root, prefixed)
    }),
  )
  const files = perRoot.flat()

  return [...files, ...dirsOf(files, prefixed)]
}

const entriesOf = (roots: readonly NamedRoot[]): Promise<Entry[]> => {
  const key = keyOf(roots)
  const cached = indexes.get(key)

  if (cached && Date.now() - cached.at < INDEX_TTL) {
    return Promise.resolve(cached.entries)
  }

  const inFlight = running.get(key)

  if (inFlight) {
    return inFlight
  }

  const task = load(roots)
    .then((entries) => {
      indexes.set(key, { at: Date.now(), entries })

      return entries
    })
    .finally(() => {
      running.delete(key)
    })

  running.set(key, task)

  return task
}

const depthOf = (path: string) => path.split('/').length

type Scored = { entry: Entry; score: number }

/**
 * Ranking: how well the query matches the path, how much of the name it covers, and how often the
 * file has been mentioned. Without a query it is only usage — the list browses what was used, and a
 * folder is not something anyone browses to.
 */
const rank = (entries: readonly Entry[], needle: string): Scored[] => {
  const scored: Scored[] = []

  for (const entry of entries) {
    const name = entry.name.toLowerCase()

    if (!needle) {
      if (entry.dir) {
        continue
      }

      // Nothing typed: a hidden file is rarely what someone came to point at
      const boost = entry.abs ? usageBoost(entry.abs) : 0

      scored.push({ entry, score: boost - (name.startsWith('.') ? 6 : 0) })
      continue
    }

    const match = fuzzyMatch(entry.path, needle)

    if (!match) {
      continue
    }

    // The whole name spelled out is a better answer than the same characters spread over the path
    const whole = name.startsWith(needle) ? 30 : name.includes(needle) ? 14 : 0
    const boost = entry.abs ? usageBoost(entry.abs) : 0

    scored.push({ entry, score: match.score + whole + boost })
  }

  return scored
}

/** The entries a mention should offer, best match first; folders join once something is typed. */
export const searchWorkspaceFiles = async (
  roots: readonly NamedRoot[],
  query: string,
): Promise<MentionFile[]> => {
  const needle = query.trim().toLowerCase()

  return rank(await entriesOf(roots), needle)
    .sort(
      (left, right) =>
        right.score - left.score ||
        // A folder and a file that match equally well: the file is the more specific answer
        Number(left.entry.dir) - Number(right.entry.dir) ||
        depthOf(left.entry.path) - depthOf(right.entry.path) ||
        left.entry.path.localeCompare(right.entry.path),
    )
    .slice(0, MAX_RESULTS)
    .map(({ entry }) => ({ path: entry.path, name: entry.name, dir: entry.dir }))
}

/** The absolute path behind a mention, for the usage record; undefined when the index moved on. */
export const indexedPathOf = async (
  roots: readonly NamedRoot[],
  path: string,
): Promise<string | undefined> =>
  (await entriesOf(roots)).find((entry) => !entry.dir && entry.path === path)?.abs
