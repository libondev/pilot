import ignore from 'ignore'
import { existsSync, promises as fs, statSync } from 'node:fs'
import { basename, dirname, join, matchesGlob, relative, sep } from 'node:path'
import * as z from 'zod'
import { listWithGit, SKIP_DIRS } from '../file-index.js'
import { defineTool } from './define.js'

/**
 * Find files by glob, without `fd`.
 *
 * pi's own `find` shells out to `fd`, which it looks up on PATH and otherwise downloads from GitHub —
 * a machine behind a proxy, or one that is simply offline, gets "fd is not available and could not be
 * downloaded" instead of a search. Node 22 added `fs.glob`, and Electron's runtime carries a Node new
 * enough for it, so the walk happens in-process: brace expansion, `?`, `[...]`, `[!...]` and an
 * `exclude` list all come from the platform, and the iterator stops as soon as the limit is reached.
 *
 * Ignore rules have three sources, in the order they are trusted:
 *
 * 1. `git ls-files` — the authoritative answer, with nested `.gitignore` files and `.git/info/exclude`
 *    already applied. It needs a Git working tree and a `git` on PATH.
 * 2. The nearest `.gitignore`, parsed with the `ignore` package, for a tree Git cannot answer for.
 *    Rules in subfolders are not read: applying those needs a rule stack per directory, and this one
 *    file covers what a project usually writes at its root.
 * 3. Nothing: the generated folders every project has are excluded by name.
 *
 * What is still ours: a pattern without a slash names a file anywhere in the tree (fd's reading),
 * and paths come back with `/`, whatever the platform separator is.
 */

const defaultLimit = 1000
const maxLimit = 10_000
/** How far above the search folder a `.git` or a `.gitignore` is still looked for. */
const maxAncestors = 20

/** Same list the `@` index skips: folders nothing searches by intent. */
const excluded = [...SKIP_DIRS].map((name) => `**/${name}/**`)

const slash = (path: string) => path.split(sep).join('/')

const resultOf = (text: string) => ({ content: [{ type: 'text' as const, text }], details: {} })

type Rules = { base: string; matcher: ReturnType<typeof ignore> }

/** The nearest folder marked as a repository, or null when nothing marks one. */
const repositoryOf = (from: string) => {
  let dir = from

  for (let depth = 0; depth < maxAncestors; depth += 1) {
    if (existsSync(join(dir, '.git'))) {
      return dir
    }

    const parent = dirname(dir)

    if (parent === dir) {
      return null
    }

    dir = parent
  }

  return null
}

const rulesOf = async (file: string, base: string): Promise<Rules | null> => {
  try {
    const text = await fs.readFile(file, 'utf-8')

    return { base, matcher: ignore().add(text) }
  } catch {
    return null
  }
}

/**
 * The `.gitignore` that applies to a tree Git cannot answer for: a repository's own file, otherwise
 * the nearest one above the search folder. The returned `base` is what the matcher's paths are
 * relative to, which is not the search folder when that folder sits inside a repository.
 */
const gitignoreOf = async (from: string): Promise<Rules | null> => {
  const repository = repositoryOf(from)

  if (repository) {
    return rulesOf(join(repository, '.gitignore'), repository)
  }

  let dir = from

  for (let depth = 0; depth < maxAncestors; depth += 1) {
    const found = await rulesOf(join(dir, '.gitignore'), dir)

    if (found) {
      return found
    }

    const parent = dirname(dir)

    if (parent === dir) {
      return null
    }

    dir = parent
  }

  return null
}

const isIgnored = (rules: Rules | null, full: string) => {
  if (!rules) {
    return false
  }

  const path = slash(relative(rules.base, full))

  // A folder outside the matcher's base is not its business
  return path.startsWith('..') ? false : rules.matcher.ignores(path)
}

/** A `git ls-files` entry is already relative to the folder the command ran in, with `/`. */
const fromGit = (listed: readonly string[], search: string, limit: number) => {
  const found: string[] = []

  for (const path of listed) {
    if (path.split('/').some((segment) => SKIP_DIRS.has(segment))) {
      continue
    }

    if (!matchesGlob(path, search)) {
      continue
    }

    found.push(path)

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
    'Returns paths relative to the searched folder, one per line.',
    'Generated folders are skipped, and so is whatever the project ignores: in a Git working tree its own rules apply, otherwise the nearest .gitignore is read (rules written in subfolders are not).',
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
      .describe('Maximum number of results (default: 1000).'),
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
    const listed = await listWithGit(target)
    let found: string[]

    if (listed) {
      found = fromGit(listed, search, limit)
    } else {
      const rules = await gitignoreOf(target)
      found = []

      for await (const entry of fs.glob(search, {
        cwd: target,
        exclude: excluded,
        withFileTypes: true,
      })) {
        if (!entry.isFile()) {
          continue
        }

        const full = join(entry.parentPath, entry.name)

        if (isIgnored(rules, full)) {
          continue
        }

        found.push(slash(relative(target, full)))

        if (found.length >= limit) {
          break
        }
      }
    }

    if (!found.length) {
      return resultOf(`No files found matching "${pattern}" under ${target}.`)
    }

    const note =
      found.length >= limit
        ? `\n\n[${limit} results limit reached. Use limit=${Math.min(limit * 2, maxLimit)} for more, or refine the pattern]`
        : ''

    return resultOf(`${found.join('\n')}${note}`)
  },
})
