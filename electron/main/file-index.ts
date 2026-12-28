import type { MentionFile } from '../../shared/chat/file-mention.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import { LRUCache } from 'lru-cache'
import { statSync } from 'node:fs'
import { posix } from 'node:path'
import { fuzzyMatch } from '../../shared/chat/fuzzy.js'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { pathDepthOf, toPosixPath } from '../../shared/core/path-text.js'
import {
  isLocalConnectionId,
  localConnectionId,
  type ConnectionId,
} from '../../shared/workspace/connections.js'
import { gitLsFilesArgs, listWithGit, parseGitLsFiles, walkFiles, SKIP_DIRS } from './file-walk.js'
import { RemoteError } from './workspace/protocol.js'
import { workspaceBackend } from './workspace/registry.js'
import { createRemoteIgnoreLookup } from './workspace/remote-ignore.js'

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

const indexes = new LRUCache<string, IndexedEntry[]>({
  max: MAX_INDEXES,
  ttl: INDEX_TTL,
  ttlAutopurge: true,
})

const running = new Map<string, Promise<IndexedEntry[]>>()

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

const remotePathOf = (root: NamedRoot, rel: string) => {
  const base = remoteBaseOf(root)

  return base ? `${base}/${rel}` : `/${rel}`
}

const remoteGitFiles = async (root: NamedRoot): Promise<string[] | null> => {
  const backend = workspaceBackend(root.connectionId)

  try {
    const result = await backend.exec.capture(root.connectionId, {
      cwd: root.path,
      mode: 'argv',
      program: 'git',
      args: gitLsFilesArgs(root.path),
      maxBuffer: 256 * 1024 * 1024,
      timeoutMs: 10_000,
    })

    if (result.exitCode !== 0) {
      return null
    }

    return parseGitLsFiles(result.stdout)
  } catch (error) {
    if (error instanceof RemoteError && (error.code === 'not_found' || error.code === 'timeout')) {
      return null
    }

    throw error
  }
}

const remoteWalkRoot = async (root: NamedRoot, prefixed: boolean): Promise<IndexedEntry[]> => {
  const backend = workspaceBackend(root.connectionId)
  const entries: IndexedEntry[] = []
  const ignored = createRemoteIgnoreLookup(root.connectionId, remoteBaseOf(root) || '/')
  let layer = [{ dir: root.path, rel: '', depth: 0 }]
  let emitted = 0

  while (layer.length && emitted < MAX_FILES) {
    const listings = await mapWithConcurrency(layer, 8, async (next) => {
      try {
        return await backend.fs.list({ connectionId: root.connectionId, path: next.dir })
      } catch (error) {
        if (
          error instanceof RemoteError &&
          ['not_found', 'not_dir', 'permission'].includes(error.code)
        ) {
          return null
        }

        throw error
      }
    })
    const nextLayer: typeof layer = []

    for (const [index, next] of layer.entries()) {
      const listing = listings[index]

      if (!listing) {
        continue
      }

      for (const entry of listing) {
        if (emitted >= MAX_FILES) {
          break
        }

        const rel = next.rel ? `${next.rel}/${entry.name}` : entry.name

        if (await ignored(remotePathOf(root, rel), entry.type === 'dir')) {
          continue
        }

        if (entry.type === 'dir') {
          if (next.depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name)) {
            nextLayer.push({ dir: remotePathOf(root, rel), rel, depth: next.depth + 1 })
          }

          continue
        }

        if (entry.type !== 'file') {
          continue
        }

        emitted += 1
        const display = prefixed ? `${root.label}/${rel}` : rel

        entries.push(toIndexed(remotePathOf(root, rel), display, entry.name, false))
      }
    }

    layer = nextLayer
  }

  return entries
}

const remoteRootEntries = async (root: NamedRoot, prefixed: boolean): Promise<IndexedEntry[]> => {
  const listed = await remoteGitFiles(root)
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

const entriesOf = (roots: readonly NamedRoot[]): Promise<IndexedEntry[]> => {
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
  const entries = await entriesOf(roots)
  const top: Scored[] = []
  const seen = new Map<string, number>()

  for (const entry of entries) {
    if (!needle) {
      if (entry.dir) {
        continue
      }

      insertTopK(top, seen, { entry, score: entry.nameLower.startsWith('.') ? -6 : 0 }, limit)
      continue
    }

    const match = fuzzyMatch(entry.display, needle)

    if (!match) {
      continue
    }

    let whole = 0

    if (entry.nameLower.startsWith(needle)) {
      whole = 30
    } else if (entry.nameLower.includes(needle)) {
      whole = 14
    }

    insertTopK(top, seen, { entry, score: match.score + whole }, limit)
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
