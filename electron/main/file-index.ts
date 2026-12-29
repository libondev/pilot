import type { MentionFile } from '../../shared/chat/file-mention.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import { LRUCache } from 'lru-cache'
import { statSync } from 'node:fs'
import { posix } from 'node:path'
import { createFuzzyIndex } from '../../shared/chat/fuzzy.js'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { pathDepthOf, toPosixPath } from '../../shared/core/path-text.js'
import {
  isLocalConnectionId,
  localConnectionId,
  type ConnectionId,
} from '../../shared/workspace/connections.js'
import { listRemoteWithGit, listWithGit, walkFiles, walkRemoteFiles } from './file-walk.js'
import { workspaceBackend } from './workspace/registry.js'

const INDEX_TTL = 15_000
const MAX_FILES = 5000
const MAX_DEPTH = 12
const MAX_INITIAL_RESULTS = 8
const MAX_SEARCH_RESULTS = 15
const MAX_GIT_FILES = 100_000
const MAX_INDEXES = 6

type IndexedEntry = MentionFile & {
  nameLower: string
  depth: number
}

type CachedIndex = {
  entries: IndexedEntry[]
  search?: (query: string) => { item: IndexedEntry; score: number }[]
}

const indexes = new LRUCache<string, CachedIndex>({
  max: MAX_INDEXES,
  ttl: INDEX_TTL,
  ttlAutopurge: true,
})

const running = new Map<string, Promise<CachedIndex>>()

const keyOf = (roots: readonly NamedRoot[]) =>
  roots.map((root) => `${root.connectionId}\u0000${root.label}\u0000${root.path}`).join('\u0001')

const toIndexed = (path: string, display: string, name: string, dir: boolean): IndexedEntry => ({
  path,
  display,
  name,
  dir,
  nameLower: name.toLowerCase(),
  depth: pathDepthOf(display),
})

const fromGit = (root: NamedRoot, paths: readonly string[], prefixed: boolean): IndexedEntry[] => {
  const limit = Math.min(paths.length, MAX_GIT_FILES)
  const base = toPosixPath(root.path).replace(/\/+$/, '')
  const label = prefixed ? `${root.label}/` : ''
  const result: IndexedEntry[] = []

  for (let i = 0; i < limit; i += 1) {
    const rel = paths[i]!
    const name = rel.slice(rel.lastIndexOf('/') + 1)

    result.push(toIndexed(`${base}/${rel}`, `${label}${rel}`, name, false))
  }

  return result
}

const walkRoot = async (root: NamedRoot, prefixed: boolean): Promise<IndexedEntry[]> => {
  const files: IndexedEntry[] = []

  for await (const file of walkFiles(root.path, { maxFiles: MAX_FILES, maxDepth: MAX_DEPTH })) {
    const name = file.path.slice(file.path.lastIndexOf('/') + 1)
    const display = prefixed ? `${root.label}/${file.path}` : file.path

    files.push(toIndexed(toPosixPath(file.abs), display, name, false))
  }

  return files
}

const dirsOf = (
  files: readonly IndexedEntry[],
  root: NamedRoot,
  prefixed: boolean,
): IndexedEntry[] => {
  const dirs = new Map<string, IndexedEntry>()
  const base = toPosixPath(root.path).replace(/\/+$/, '')
  const prefix = `${base}/`
  const label = prefixed ? `${root.label}/` : ''

  for (const file of files) {
    if (!file.path.startsWith(prefix)) {
      continue
    }

    const tail = file.path.slice(prefix.length)
    let slash = tail.indexOf('/')
    let prev = 0

    while (slash !== -1) {
      const rel = tail.slice(0, slash + 1)

      if (!dirs.has(rel)) {
        const name = tail.slice(prev, slash)

        dirs.set(rel, toIndexed(`${prefix}${rel}`, `${label}${rel}`, name || rel, true))
      }

      prev = slash + 1
      slash = tail.indexOf('/', prev)
    }
  }

  return [...dirs.values()]
}

const remoteBaseOf = (root: NamedRoot) => toPosixPath(root.path).replace(/\/+$/, '')

const remoteWalkRoot = async (root: NamedRoot, prefixed: boolean): Promise<IndexedEntry[]> => {
  const entries: IndexedEntry[] = []

  await walkRemoteFiles({
    connectionId: root.connectionId,
    root: root.path,
    ignoreBase: remoteBaseOf(root) || '/',
    maxDepth: MAX_DEPTH,
    onEntry: ({ path, rel, name }) => {
      if (entries.length >= MAX_FILES) {
        return false
      }

      const display = prefixed ? `${root.label}/${rel}` : rel

      entries.push(toIndexed(path, display, name, false))

      return entries.length < MAX_FILES
    },
  })

  return entries
}

const remoteRootEntries = async (root: NamedRoot, prefixed: boolean): Promise<IndexedEntry[]> => {
  const listed = await listRemoteWithGit(root.connectionId, root.path)
  const files = listed ? fromGit(root, listed, prefixed) : await remoteWalkRoot(root, prefixed)

  return [...files, ...dirsOf(files, root, prefixed)]
}

const load = async (roots: readonly NamedRoot[]): Promise<IndexedEntry[]> => {
  const prefixed = roots.length > 1
  const perRoot = await Promise.all(
    roots.map(async (root) => {
      if (!isLocalConnectionId(root.connectionId)) {
        return remoteRootEntries(root, prefixed)
      }

      const listed = await listWithGit(root.path)
      const files = listed ? fromGit(root, listed, prefixed) : await walkRoot(root, prefixed)

      return [...files, ...dirsOf(files, root, prefixed)]
    }),
  )

  return perRoot.flat()
}

const entriesOf = (roots: readonly NamedRoot[]): Promise<CachedIndex> => {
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
    .then((entries): CachedIndex => {
      const index: CachedIndex = { entries }

      indexes.set(key, index)

      return index
    })
    .finally(() => {
      running.delete(key)
    })

  running.set(key, task)

  return task
}

type Scored = { entry: IndexedEntry; score: number }

const compareScored = (left: Scored, right: Scored) => {
  if (left.score !== right.score) {
    return right.score - left.score
  }

  if (left.entry.dir !== right.entry.dir) {
    return left.entry.dir ? 1 : -1
  }

  if (left.entry.depth !== right.entry.depth) {
    return left.entry.depth - right.entry.depth
  }

  if (left.entry.display < right.entry.display) {
    return -1
  }

  return left.entry.display > right.entry.display ? 1 : 0
}

/** Keeps the top `limit` unique-path entries in O(N * K) without sorting up to 100k items. */
const insertTopK = (top: Scored[], seen: Map<string, number>, candidate: Scored, limit: number) => {
  const existingIndex = seen.get(candidate.entry.path)

  if (existingIndex !== undefined) {
    if (compareScored(candidate, top[existingIndex]!) >= 0) {
      return
    }

    top.splice(existingIndex, 1)
  } else if (top.length >= limit && compareScored(candidate, top[top.length - 1]!) >= 0) {
    return
  }

  let insertAt = top.length

  while (insertAt > 0 && compareScored(candidate, top[insertAt - 1]!) < 0) {
    insertAt -= 1
  }

  top.splice(insertAt, 0, candidate)

  if (top.length > limit) {
    const dropped = top.pop()!
    seen.delete(dropped.entry.path)
  }

  for (let i = insertAt; i < top.length; i += 1) {
    seen.set(top[i]!.entry.path, i)
  }
}

export const searchWorkspaceFiles = async (
  roots: readonly NamedRoot[],
  query: string,
): Promise<MentionFile[]> => {
  const needle = query.trim().toLowerCase()
  const limit = needle ? MAX_SEARCH_RESULTS : MAX_INITIAL_RESULTS
  const index = await entriesOf(roots)
  const top: Scored[] = []
  const seen = new Map<string, number>()

  if (!needle) {
    for (const entry of index.entries) {
      if (entry.dir) {
        continue
      }

      insertTopK(top, seen, { entry, score: entry.nameLower.startsWith('.') ? -6 : 0 }, limit)
    }
  } else {
    index.search ??= createFuzzyIndex(index.entries, (entry) => entry.display)

    for (const match of index.search(needle)) {
      const entry = match.item
      let whole = 0

      if (entry.nameLower.startsWith(needle)) {
        whole = 30
      } else if (entry.nameLower.includes(needle)) {
        whole = 14
      }

      insertTopK(top, seen, { entry, score: match.score + whole }, limit)
    }
  }

  return top.map(({ entry }) => ({
    path: entry.path,
    display: entry.display,
    name: entry.name,
    dir: entry.dir,
  }))
}

export const mentionPathOf = async (
  absolute: string,
  connectionId: ConnectionId = localConnectionId,
): Promise<string | undefined> => {
  if (isLocalConnectionId(connectionId)) {
    let target: string
    let dir: boolean

    try {
      target = canonicalPath(absolute)
      dir = statSync(target).isDirectory()
    } catch {
      return undefined
    }

    return `${toPosixPath(target)}${dir ? '/' : ''}`
  }

  const path = posix.normalize(absolute)

  try {
    const info = await workspaceBackend(connectionId).fs.stat({ connectionId, path })

    return `${toPosixPath(path)}${info.type === 'dir' ? '/' : ''}`
  } catch {
    return undefined
  }
}
