import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import { statSync } from 'node:fs'
import { basename, matchesGlob, posix as pathPosix, relative } from 'node:path'
import * as z from 'zod'
import { mapWithConcurrency } from '../../../shared/core/concurrency.js'
import { pathDepthOf, toPosixPath } from '../../../shared/core/path-text.js'
import { isLocalConnectionId, type ConnectionId } from '../../../shared/workspace/connections.js'
import { SKIP_DIRS, gitLsFilesArgs, listWithGit, parseGitLsFiles, walkFiles } from '../file-walk.js'
import { RemoteError } from '../workspace/protocol.js'
import { workspaceBackend, workspacePathOptions } from '../workspace/registry.js'
import { createRemoteIgnoreLookup } from '../workspace/remote-ignore.js'
import { defineTool, textResult } from './define.js'
import { isInside, isInsideConnection } from './paths.js'

/**
 * Find files by glob, without `fd`.
 *
 * pi's own `find` shells out to `fd`, which it looks up on PATH and otherwise downloads from GitHub —
 * a machine behind a proxy, or one that is simply offline, gets "fd is not available" instead of a
 * search. This walks in-process through `walkFiles`, the same traversal the `@` index uses.
 *
 * Ignore rules are the ones the `@` list uses: `git ls-files` inside a working tree (nested
 * `.gitignore`, `.git/info/exclude` and the repository's configuration applied), otherwise
 * `walkFiles` from the base of the workspace folder that holds the search folder.
 *
 * What is still ours: a pattern without a slash names a file anywhere in the tree (fd's reading),
 * paths come back with `/`, and the output is sorted shallow first. It walks rather than borrow the
 * `@` index's cache, whose budget (5000 files, a second stale) drops files silently. A wildcard
 * leaves a leading dot alone (`*.ts` misses `.foo.ts`, as `fd` reads it).
 */

// A long list costs every later turn and models read only its beginning: the default trades a
// second call, which the note offers, for a much smaller answer
const defaultLimit = 300
const maxLimit = 10_000
/** How many files a search may look at before it answers with what it has. */
const maxScanned = 50_000

const sortPaths = (paths: string[]) =>
  paths.sort((left, right) => {
    const depth = pathDepthOf(left) - pathDepthOf(right)

    if (depth !== 0) {
      return depth
    }

    if (left === right) {
      return 0
    }

    return left < right ? -1 : 1
  })

/** The folder whose rules govern the search: the workspace folder holding it, else itself. */
const baseOf = (roots: readonly { path: string }[], target: string) =>
  roots.find((root) => isInside(root.path, target))?.path ?? target

/**
 * A `git ls-files` entry is relative to the base folder the command ran in, while the pattern is
 * measured from the search folder, so the path is rebased before matching.
 */
const fileMatchResult = (name: string, pattern: string, target: string) =>
  matchesGlob(name, pattern)
    ? textResult(name)
    : textResult(`No files found matching "${pattern}" under ${target}.`)

const findResultOf = (
  found: string[],
  options: { pattern: string; target: string; limit: number; scanned: number },
) => {
  const { pattern, target, limit, scanned } = options

  if (!found.length) {
    return textResult(
      scanned >= maxScanned
        ? `No files found matching "${pattern}" in the first ${maxScanned} files under ${target}. Narrow the path or the pattern.`
        : `No files found matching "${pattern}" under ${target}.`,
    )
  }

  let note = ''

  if (found.length >= limit) {
    note = `\n\n[${limit} results limit reached. Use limit=${Math.min(limit * 2, maxLimit)} for more, or narrow the path or refine the pattern]`
  } else if (scanned >= maxScanned) {
    note = `\n\n[Only the first ${maxScanned} files were searched. Narrow the path or the pattern for a complete answer]`
  }

  return textResult(`${found.join('\n')}${note}`)
}

const fromGit = (listed: readonly string[], prefix: string, search: string, limit: number) => {
  const found: string[] = []

  for (const path of listed) {
    if (prefix && !path.startsWith(`${prefix}/`)) {
      continue
    }

    const rel = prefix ? path.slice(prefix.length + 1) : path

    if (!matchesGlob(rel, search)) {
      continue
    }

    found.push(rel)

    if (found.length >= limit) {
      break
    }
  }

  return found
}

const remoteFind = async (options: {
  connectionId: ConnectionId
  target: string
  pattern: string
  limit: number
  roots: readonly NamedRoot[]
}) => {
  const { connectionId, target, pattern, limit, roots } = options
  const backend = workspaceBackend(connectionId)
  let info

  try {
    info = await backend.fs.stat({ connectionId, path: target })
  } catch (error) {
    if (error instanceof RemoteError && error.code === 'not_found') {
      return textResult(`The path "${target}" does not exist.`)
    }

    throw error
  }

  if (info.type !== 'dir') {
    return fileMatchResult(pathPosix.basename(target), pattern, target)
  }

  const search = pattern.includes('/') ? pattern : `**/${pattern}`
  const base =
    roots.find(
      (root) =>
        root.connectionId === connectionId &&
        isInsideConnection(connectionId, root.path, target, workspacePathOptions()),
    )?.path ?? target
  const rawPrefix = base === target ? '' : pathPosix.relative(base, target)
  const prefix = rawPrefix === '.' ? '' : rawPrefix
  let found: string[] = []
  let scanned = 0
  let listed: string[] | null = null

  try {
    const result = await backend.exec.capture(connectionId, {
      cwd: base,
      mode: 'argv',
      program: 'git',
      args: gitLsFilesArgs(base, prefix || '.'),
      maxBuffer: 256 * 1024 * 1024,
      timeoutMs: 10_000,
    })

    if (result.exitCode === 0) {
      listed = parseGitLsFiles(result.stdout)
    }
  } catch (error) {
    if (error instanceof RemoteError && error.code !== 'timeout' && error.code !== 'not_found') {
      throw error
    }

    listed = null
  }

  if (listed) {
    found = fromGit(listed, prefix, search, limit)
  } else {
    const ignored = createRemoteIgnoreLookup(connectionId, base)
    let layer = [{ path: target, rel: '' }]

    while (layer.length > 0 && found.length < limit && scanned < maxScanned) {
      const listings = await mapWithConcurrency(layer, 8, async (current) => {
        try {
          return await backend.fs.list({ connectionId, path: current.path })
        } catch (error) {
          if (
            error instanceof RemoteError &&
            (error.code === 'not_found' || error.code === 'permission')
          ) {
            return null
          }

          throw error
        }
      })
      const nextLayer: typeof layer = []

      outer: for (const [index, current] of layer.entries()) {
        const entries = listings[index]

        if (!entries) {
          continue
        }

        for (const entry of entries) {
          const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name

          if (await ignored(`${current.path}/${entry.name}`, entry.type === 'dir')) {
            continue
          }

          if (entry.type === 'dir') {
            if (!SKIP_DIRS.has(entry.name)) {
              nextLayer.push({ path: `${current.path}/${entry.name}`, rel })
            }

            continue
          }

          if (entry.type !== 'file' && entry.type !== 'symlink') {
            continue
          }

          scanned += 1

          if (matchesGlob(rel, search)) {
            found.push(rel)
          }

          if (found.length >= limit || scanned >= maxScanned) {
            break outer
          }
        }
      }

      layer = nextLayer
    }
  }

  sortPaths(found)

  return findResultOf(found, { pattern, target, limit, scanned })
}

export const findModule = defineTool({
  name: 'find',
  replay: 'safe',
  concurrencySafe: true,
  label: 'Find files',
  defaultMode: 'always',
  description: [
    "Find files by name or glob pattern, at any depth in the workspace — '*.ts', '**/*.json', 'src/**/*.test.ts'.",
    'Returns paths relative to the searched folder, one per line, shallowest first, at most 300 — pass a larger limit or a narrower path when you need more.',
    'Skips generated and ignored folders.',
  ].join(' '),
  group: 'workspace',
  schema: z.object({
    pattern: z
      .string()
      .describe("Glob pattern to match, e.g. '*.ts', '**/*.json', or 'src/**/*.spec.ts'."),
    path: z.string().optional().describe('Folder to search in. Defaults to the workspace root.'),
    limit: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('Maximum number of results (default: 300).'),
  }),
  execute: async (params, host) => {
    const pattern = toPosixPath(params.pattern.trim())

    if (!pattern) {
      return textResult('Pass a glob pattern, for example "*.ts" or "src/**/*.test.ts".')
    }

    const resolved = host.resolvePath(params.path ?? '.')
    const target = resolved.path
    const limit = Math.min(params.limit ?? defaultLimit, maxLimit)

    if (!isLocalConnectionId(resolved.location.connectionId)) {
      return remoteFind({
        connectionId: resolved.location.connectionId,
        target,
        pattern,
        limit,
        roots: host.roots,
      })
    }

    let isDirectory = true

    try {
      isDirectory = statSync(target).isDirectory()
    } catch {
      return textResult(`The path "${target}" does not exist.`)
    }

    // A file target answers one question: does this name match? No walk, same glob engine
    if (!isDirectory) {
      return fileMatchResult(basename(target), pattern, target)
    }

    const search = pattern.includes('/') ? pattern : `**/${pattern}`
    const base = baseOf(host.roots, target)
    const prefix = base === target ? '' : toPosixPath(relative(base, target))
    const listed = await listWithGit(base, prefix || '.')
    let found: string[]

    let scanned = 0

    if (listed) {
      found = fromGit(listed, prefix, search, limit)
    } else {
      found = []

      for await (const file of walkFiles(target, { ignoreRoot: base, maxFiles: maxScanned })) {
        scanned += 1

        if (!matchesGlob(file.path, search)) {
          continue
        }

        found.push(file.path)

        if (found.length >= limit) {
          break
        }
      }
    }

    sortPaths(found)

    return findResultOf(found, { pattern, target, limit, scanned })
  },
})
