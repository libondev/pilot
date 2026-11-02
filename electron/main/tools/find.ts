import { statSync } from 'node:fs'
import { basename, matchesGlob, relative } from 'node:path'
import * as z from 'zod'
import { listWithGit, walkFiles } from '../file-walk.js'
import { defineTool } from './define.js'
import { isInside } from './paths.js'

/**
 * Find files by glob, without `fd`.
 *
 * pi's own `find` shells out to `fd`, which it looks up on PATH and otherwise downloads from GitHub —
 * a machine behind a proxy, or one that is simply offline, gets "fd is not available and could not be
 * downloaded" instead of a search. The walk happens in-process through `walkFiles`, the same
 * traversal the `@` index uses, and names are matched with the platform's glob engine.
 *
 * Ignore rules are the ones the `@` list uses, so both answer with the same files:
 *
 * 1. `git ls-files` — the authoritative answer inside a working tree, with nested `.gitignore`
 *    files, `.git/info/exclude` and the repository's own configuration already applied.
 * 2. `walkFiles`, which applies `SKIP_DIRS` and the `.gitignore` files from the tree's base down,
 *    for a folder Git cannot answer for. The base is the workspace folder holding the search
 *    folder, or the search folder itself when it sits outside the workspace — the same base the `@`
 *    index walks from.
 *
 * What is still ours: a pattern without a slash names a file anywhere in the tree (fd's reading),
 * paths come back with `/` whatever the platform separator is, and the output is sorted shallow
 * first so the same search answers in the same order whether Git or the walk found the files.
 *
 * The `@` index keeps a cache of its entries; this walks rather than borrow it, because that cache
 * is a dropdown's budget — 5000 files, a second stale — and a search must not inherit a cap that
 * drops files silently. A wildcard also leaves a leading dot alone (`*.ts` misses `.foo.ts`, as
 * `fd` reads it), while the mention list may still offer that file.
 */

// A long list costs every later turn and models read only its beginning: the default trades a
// second call, which the note offers, for a much smaller answer
const defaultLimit = 300
const maxLimit = 10_000
/** How many files a search may look at before it answers with what it has. */
const maxScanned = 50_000

const slash = (path: string) => path.split(/[\\/]+/).join('/')

const resultOf = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} })

const depthOf = (path: string) => path.split('/').length

/** Shallow first, then by path: the same order whichever way the files were found. */
const sortPaths = (paths: string[]) =>
  paths.sort(
    (left, right) => depthOf(left) - depthOf(right) || left.localeCompare(right),
  )

/** The folder whose rules govern the search: the workspace folder holding it, else itself. */
const baseOf = (roots: readonly { path: string }[], target: string) =>
  roots.find((root) => isInside(root.path, target))?.path ?? target

/**
 * A `git ls-files` entry is relative to the base folder the command ran in, while the pattern is
 * measured from the search folder, so the path is rebased before matching.
 */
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

export const findModule = defineTool({
  name: 'find',
  label: 'Find files',
  description: [
    'Find files whose path matches a glob pattern.',
    "Use it to locate files by name or shape — '*.ts', '**/*.json', 'src/**/*.test.ts'.",
    'Returns paths relative to the searched folder, one per line, shallowest first, at most 300 — pass a larger limit or a narrower path when you need more.',
    'Generated folders are skipped, and so is whatever the project ignores: in a Git working tree its own rules apply, otherwise the .gitignore files of the tree — the same set the @ file list uses.',
  ].join(' '),
  group: 'workspace',
  core: true,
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
    const pattern = params.pattern.trim().replace(/\\/g, '/')

    if (!pattern) {
      return resultOf('Pass a glob pattern, for example "*.ts" or "src/**/*.test.ts".')
    }

    const target = host.resolvePath(params.path ?? '.').path
    const limit = Math.min(params.limit ?? defaultLimit, maxLimit)

    let isDirectory = true

    try {
      isDirectory = statSync(target).isDirectory()
    } catch {
      return resultOf(`The path "${target}" does not exist.`)
    }

    // A file target answers one question: does this name match? No walk, same glob engine
    if (!isDirectory) {
      const name = basename(target)

      return matchesGlob(name, pattern)
        ? resultOf(name)
        : resultOf(`No files found matching "${pattern}" under ${target}.`)
    }

    // `*.ts` means "any file with that name, at any depth" to the person typing it. fd reads a
    // slash-less pattern as a name rather than a path, and so does this.
    const search = pattern.includes('/') ? pattern : `**/${pattern}`
    const base = baseOf(host.roots, target)
    const prefix = base === target ? '' : slash(relative(base, target))
    const listed = await listWithGit(base)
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

    if (!found.length) {
      return resultOf(
        scanned >= maxScanned
          ? `No files found matching "${pattern}" in the first ${maxScanned} files under ${target}. Narrow the path or the pattern.`
          : `No files found matching "${pattern}" under ${target}.`,
      )
    }

    const note =
      found.length >= limit
        ? `\n\n[${limit} results limit reached. Use limit=${Math.min(limit * 2, maxLimit)} for more, or narrow the path or refine the pattern]`
        : scanned >= maxScanned
          ? `\n\n[Only the first ${maxScanned} files were searched. Narrow the path or the pattern for a complete answer]`
          : ''

    return resultOf(`${found.join('\n')}${note}`)
  },
})
