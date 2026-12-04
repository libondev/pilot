import { statSync } from 'node:fs'
import { basename, matchesGlob, relative } from 'node:path'
import * as z from 'zod'
import { pathDepthOf } from '../../../shared/core/path-text.js'
import { listWithGit, walkFiles } from '../file-walk.js'
import { defineTool, textResult } from './define.js'
import { isInside } from './paths.js'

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

const slash = (path: string) => path.split(/[\\/]+/).join('/')

/** Shallow first, then by path: the same order whichever way the files were found. */
const sortPaths = (paths: string[]) =>
  paths.sort((left, right) => pathDepthOf(left) - pathDepthOf(right) || left.localeCompare(right))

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
    const pattern = params.pattern.trim().replace(/\\/g, '/')

    if (!pattern) {
      return textResult('Pass a glob pattern, for example "*.ts" or "src/**/*.test.ts".')
    }

    const target = host.resolvePath(params.path ?? '.').path
    const limit = Math.min(params.limit ?? defaultLimit, maxLimit)

    let isDirectory = true

    try {
      isDirectory = statSync(target).isDirectory()
    } catch {
      return textResult(`The path "${target}" does not exist.`)
    }

    // A file target answers one question: does this name match? No walk, same glob engine
    if (!isDirectory) {
      const name = basename(target)

      return matchesGlob(name, pattern)
        ? textResult(name)
        : textResult(`No files found matching "${pattern}" under ${target}.`)
    }

    // `*.ts` means "any file with that name, at any depth" to the person typing it; fd reads a
    // slash-less pattern as a name, and so does this.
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
  },
})
