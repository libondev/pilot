import { execFile } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createIgnoreLookup } from './git-ignore.js'

/**
 * Walking a folder without Git: the one traversal the `@` index and the `find` tool share, so the
 * files they can see are decided by the same rules rather than by two copies of them.
 *
 * Breadth first, because a cap should cut the deepest part of a tree rather than one unlucky
 * branch, and because a shallow file is the better answer for both a mention list and a search.
 *
 * The caps stay with the caller: a dropdown and a search answer different questions, and the budget
 * is the one place that difference is allowed to show. Everything else — which folders are skipped,
 * what the ignore rules hide, the order files come in — is decided here.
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

export type WalkFile = {
  /** Path relative to the walk root, with `/` whatever the platform separator is. */
  path: string
  abs: string
}

export type WalkOptions = {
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
        path: relative(root, absolute)
          .split(/[\\/]+/)
          .join('/'),
        abs: absolute,
      }
    }
  }
}
