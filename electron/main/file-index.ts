import type { MentionFile } from '../../shared/chat/file-mention.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import { LRUCache } from 'lru-cache'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { fuzzyMatch } from '../../shared/chat/fuzzy.js'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { toPosixPath } from '../../shared/core/path-text.js'
import { listWithGit, walkFiles } from './file-walk.js'

/**
 * The index behind `@`. A git folder is read from `git ls-files`, so tracked and untracked-but-not-
 * ignored files come back in one call with the project's own ignore rules applied; anything else is
 * walked. Folders join the index for free: every ancestor of a file is one. The result is cached for
 * a moment, because a mention filters an array on every keystroke.
 *
 * `path` is absolute — the form a mention sends, the same one a dropped file gets. `display` is what
 * the dropdown shows: relative to its folder, with the folder's label in front when the workspace
 * holds several. Both are decided here, so the renderer never parses a path.
 */

// Almost every keystroke filters, but a file created a second ago should still show up
const INDEX_TTL = 1000
// A dropdown's budget, not a search's: past these numbers the list stops offering files instead of
// the index claiming they do not exist. `find` keeps its own, larger budget for the same tree.
const MAX_FILES = 5000
const MAX_DEPTH = 12
const MAX_RESULTS = 50
const MAX_GIT_FILES = 100_000
/** One entry is one workspace's index; a long session that visits more is bounded by the TTL. */
const MAX_INDEXES = 6

type Entry = MentionFile

const indexes = new LRUCache<string, Entry[]>({
  max: MAX_INDEXES,
  ttl: INDEX_TTL,
  ttlAutopurge: true,
})

// A second request while the first read is still running waits for it instead of reading again
const running = new Map<string, Promise<Entry[]>>()

const keyOf = (roots: readonly NamedRoot[]) =>
  roots.map((root) => `${root.label}\u0000${root.path}`).join('\u0001')

const fromGit = (root: NamedRoot, paths: readonly string[], prefixed: boolean): Entry[] =>
  paths.slice(0, MAX_GIT_FILES).map((path) => ({
    path: toPosixPath(join(root.path, path)),
    display: prefixed ? `${root.label}/${path}` : path,
    name: path.slice(path.lastIndexOf('/') + 1),
    dir: false,
  }))

const walkRoot = async (root: NamedRoot, prefixed: boolean): Promise<Entry[]> => {
  const files: Entry[] = []

  for await (const file of walkFiles(root.path, { maxFiles: MAX_FILES, maxDepth: MAX_DEPTH })) {
    files.push({
      path: toPosixPath(file.abs),
      display: prefixed ? `${root.label}/${file.path}` : file.path,
      name: file.path.slice(file.path.lastIndexOf('/') + 1),
      dir: false,
    })
  }

  return files
}

/**
 * Folders of the files that are there, in both spellings. The root itself is not one of them:
 * mentioning it would only repeat what the prompt already says.
 */
const dirsOf = (files: readonly Entry[], root: NamedRoot, prefixed: boolean): Entry[] => {
  const dirs = new Map<string, Entry>()
  const base = toPosixPath(root.path).replace(/\/+$/, '')
  const label = prefixed ? `${root.label}/` : ''

  for (const file of files) {
    if (!file.path.startsWith(`${base}/`)) {
      continue
    }

    const parts = file.path.slice(base.length + 1).split('/')

    for (let depth = 1; depth < parts.length; depth += 1) {
      const rel = `${parts.slice(0, depth).join('/')}/`

      if (!dirs.has(rel)) {
        dirs.set(rel, {
          path: `${base}/${rel}`,
          display: `${label}${rel}`,
          name: parts[depth - 1] ?? rel,
          dir: true,
        })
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
      const files = listed ? fromGit(root, listed, prefixed) : await walkRoot(root, prefixed)

      return [...files, ...dirsOf(files, root, prefixed)]
    }),
  )

  return perRoot.flat()
}

const entriesOf = (roots: readonly NamedRoot[]): Promise<Entry[]> => {
  const key = keyOf(roots)
  const cached = indexes.get(key)

  if (cached) {
    return Promise.resolve(cached)
  }

  const inFlight = running.get(key)

  if (inFlight) {
    return inFlight
  }

  const task = load(roots)
    .then((entries) => {
      indexes.set(key, entries)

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

/** Ranking: how well the query matches the shown path and how much of the name it covers. */
const rank = (entries: readonly Entry[], needle: string): Scored[] => {
  const scored: Scored[] = []

  for (const entry of entries) {
    const name = entry.name.toLowerCase()

    if (!needle) {
      if (entry.dir) {
        continue
      }

      // Nothing typed: a hidden file is rarely what someone came to point at
      scored.push({ entry, score: name.startsWith('.') ? -6 : 0 })
      continue
    }

    const match = fuzzyMatch(entry.display, needle)

    if (!match) {
      continue
    }

    // The whole name spelled out is a better answer than the same characters spread over the path
    let whole = 0

    if (name.startsWith(needle)) {
      whole = 30
    } else if (name.includes(needle)) {
      whole = 14
    }

    scored.push({ entry, score: match.score + whole })
  }

  return scored
}

/** The entries a mention should offer, best match first; folders join once something is typed. */
export const searchWorkspaceFiles = async (
  roots: readonly NamedRoot[],
  query: string,
): Promise<MentionFile[]> => {
  const needle = query.trim().toLowerCase()

  const ranked = rank(await entriesOf(roots), needle).sort(
    (left, right) =>
      right.score - left.score ||
      // A folder and a file that match equally well: the file is the more specific answer
      Number(left.entry.dir) - Number(right.entry.dir) ||
      depthOf(left.entry.display) - depthOf(right.entry.display) ||
      left.entry.display.localeCompare(right.entry.display),
  )
  const found: MentionFile[] = []
  const seen = new Set<string>()

  for (const { entry } of ranked) {
    // Nested workspace folders index the same file twice, and an absolute path names it once
    if (seen.has(entry.path)) {
      continue
    }

    seen.add(entry.path)
    found.push({
      path: entry.path,
      display: entry.display,
      name: entry.name,
      dir: entry.dir,
    })

    if (found.length >= MAX_RESULTS) {
      break
    }
  }

  return found
}

/**
 * A dropped path in the spelling a mention uses: absolute, with `/` separators, or undefined when the
 * path is gone. Ignore rules are deliberately not applied — a drop is a decision no `.gitignore`
 * overrides — while search and `find` still hide what the project ignores.
 */
export const mentionPathOf = (absolute: string): string | undefined => {
  let target: string
  let dir: boolean

  try {
    target = canonicalPath(absolute)
    dir = statSync(target).isDirectory()
  } catch {
    return undefined
  }

  // Only the backslashes change: a UNC path starts with two separators that have to survive
  return `${toPosixPath(target)}${dir ? '/' : ''}`
}
