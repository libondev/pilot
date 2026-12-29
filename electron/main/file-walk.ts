import type { ConnectionId } from '../../shared/workspace/connections.js'
import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, posix, relative } from 'node:path'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { toPosixPath } from '../../shared/core/path-text.js'
import { createIgnoreLookup } from './git-ignore.js'
import { RemoteError } from './workspace/protocol.js'
import { workspaceBackend } from './workspace/registry.js'
import { createRemoteIgnoreLookup } from './workspace/remote-ignore.js'

/**
 * Walking a folder without Git: the one traversal the `@` index and the `find` tool share, so the
 * files they can see are decided by the same rules.
 *
 * Breadth first, because a cap should cut the deepest part of a tree rather than one unlucky branch,
 * and because a shallow file is the better answer for both a mention list and a search.
 *
 * The caps stay with the caller: a dropdown and a search answer different questions.
 */

const GIT_TIMEOUT = 10_000
const YIELD_EVERY = 64

// Anything a build, a dependency manager or a home directory's own furniture writes: large,
// generated, and never worth searching. Only the walk needs this: git already knows what to ignore.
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

export const gitLsFilesArgs = (base: string, prefix = '.'): string[] => [
  '--no-optional-locks',
  '-c',
  'core.quotepath=false',
  '-C',
  base,
  'ls-files',
  '--cached',
  '--others',
  '--exclude-standard',
  '-z',
  '--',
  prefix,
]

export const parseGitLsFiles = (stdout: string | Buffer): string[] =>
  (typeof stdout === 'string' ? stdout : stdout.toString('utf8')).split('\0').filter(Boolean)

export const listWithGit = (dir: string, subPath = '.'): Promise<string[] | null> =>
  new Promise((resolve) => {
    execFile(
      'git',
      gitLsFilesArgs(dir, subPath),
      { timeout: GIT_TIMEOUT, maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        resolve(error ? null : parseGitLsFiles(stdout))
      },
    )
  })

type WalkFile = {
  /** Path relative to the walk root, with `/` whatever the platform separator is. */
  path: string
  abs: string
}

type WalkOptions = {
  /** The folder the `.gitignore` chain is read from; the walk root itself by default. */
  ignoreRoot?: string
  maxFiles?: number
  maxDepth?: number
}

/**
 * The files under `root`, one by one, so a caller that has seen enough can stop. A folder whose
 * name is in `SKIP_DIRS`, or that the ignore rules hide, is never entered.
 */
export async function* walkFiles(
  root: string,
  options: WalkOptions = {},
): AsyncGenerator<WalkFile> {
  const maxFiles = options.maxFiles ?? Number.POSITIVE_INFINITY
  const maxDepth = options.maxDepth ?? Number.POSITIVE_INFINITY
  const ignored = createIgnoreLookup(options.ignoreRoot ?? root)
  const queue = [{ dir: root, depth: 0 }]
  let emitted = 0

  for (let cursor = 0; cursor < queue.length && emitted < maxFiles; cursor += 1) {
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
      // An unreadable folder is not worth failing the whole walk for
      continue
    }

    for (const entry of entries) {
      if (emitted >= maxFiles) {
        return
      }

      const absolute = join(next.dir, entry.name)

      if (ignored(absolute, entry.isDirectory())) {
        continue
      }

      if (entry.isDirectory()) {
        if (next.depth < maxDepth && !SKIP_DIRS.has(entry.name)) {
          queue.push({ dir: absolute, depth: next.depth + 1 })
        }

        continue
      }

      if (!entry.isFile()) {
        continue
      }

      emitted += 1
      yield {
        path: toPosixPath(relative(root, absolute)),
        abs: absolute,
      }
    }
  }
}

export const listRemoteWithGit = async (
  connectionId: ConnectionId,
  base: string,
  subPath = '.',
): Promise<string[] | null> => {
  const backend = workspaceBackend(connectionId)

  try {
    const result = await backend.exec.capture(connectionId, {
      cwd: base,
      mode: 'argv',
      program: 'git',
      args: gitLsFilesArgs(base, subPath),
      maxBuffer: 256 * 1024 * 1024,
      timeoutMs: GIT_TIMEOUT,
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

/** Breadth-first remote traversal sharing ignore rules and skip directories with `walkFiles`. */
export const walkRemoteFiles = async (options: {
  connectionId: ConnectionId
  root: string
  ignoreBase: string
  maxDepth?: number
  includeSymlinks?: boolean
  onEntry: (entry: { path: string; rel: string; name: string }) => boolean | void
}): Promise<void> => {
  const backend = workspaceBackend(options.connectionId)
  const ignored = createRemoteIgnoreLookup(options.connectionId, options.ignoreBase)
  let layer = [{ path: options.root, rel: '', depth: 0 }]

  while (layer.length > 0) {
    const listings = await mapWithConcurrency(layer, 8, async (current) => {
      try {
        return await backend.fs.list({ connectionId: options.connectionId, path: current.path })
      } catch (error) {
        if (
          error instanceof RemoteError &&
          (error.code === 'not_found' || error.code === 'not_dir' || error.code === 'permission')
        ) {
          return null
        }

        throw error
      }
    })
    const nextLayer: typeof layer = []

    for (const [index, current] of layer.entries()) {
      const entries = listings[index]

      if (!entries) {
        continue
      }

      for (const entry of entries) {
        const entryPath = posix.join(current.path, entry.name)
        const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name

        if (await ignored(entryPath, entry.type === 'dir')) {
          continue
        }

        if (entry.type === 'dir') {
          const withinDepth = options.maxDepth === undefined || current.depth < options.maxDepth

          if (withinDepth && !SKIP_DIRS.has(entry.name)) {
            nextLayer.push({ path: entryPath, rel, depth: current.depth + 1 })
          }

          continue
        }

        if (entry.type !== 'file' && !(options.includeSymlinks && entry.type === 'symlink')) {
          continue
        }

        if (options.onEntry({ path: entryPath, rel, name: entry.name }) === false) {
          return
        }
      }
    }

    layer = nextLayer
  }
}
