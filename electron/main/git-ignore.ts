import ignore from 'ignore'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, posix, relative, sep } from 'node:path'
import { toPosixPath } from '../../shared/core/path-text.js'
import { stripBom } from '../../shared/core/text-format.js'

/**
 * One tree's ignore rules: the `.gitignore` files from a base folder down, asked as a question about a
 * path. The `@` walk and the `find` tool both use this, so what they can see is one set of files.
 *
 * A rule belongs to the file that wrote it, so each file gets its own matcher and the path is taken
 * relative to that file's folder. Deeper files come later — the order git resolves them in.
 */

export type IgnoreRules = {
  base: string
  matcher: ReturnType<typeof ignore>
}

/** Answers "does this tree hide this path"; a folder is spelled with a trailing slash. */
type IgnoreLookup = (absolute: string, dir: boolean) => boolean

/** A parsed `.gitignore`; null for a file that holds nothing but comments and blank lines. */
export const parseIgnoreFile = (content: string, base: string): IgnoreRules | null => {
  // A Windows editor may save with a BOM, which `ignore` would read as part of the first pattern
  const text = stripBom(content)
  const hasRule = text.split(/\r?\n/).some((line) => line.trim() && !line.startsWith('#'))

  return hasRule ? { base, matcher: ignore().add(text) } : null
}

/** Whether the chain excludes a path; `build/` matches only a folder, `build` matches either. */
export const isIgnored = (
  rules: readonly IgnoreRules[],
  absolute: string,
  dir: boolean,
  mode: 'native' | 'posix' = 'native',
): boolean => {
  let ignored = false

  for (const rule of rules) {
    const rel =
      mode === 'posix' ? posix.relative(rule.base, absolute) : relative(rule.base, absolute)
    const outside =
      mode === 'posix'
        ? !rel || posix.isAbsolute(rel) || rel === '..' || rel.startsWith('../')
        : !rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)

    // Another volume, or outside the folder these rules were read from
    if (outside) {
      continue
    }

    const normalized = mode === 'posix' ? rel : toPosixPath(rel)
    const verdict = rule.matcher.test(dir ? `${normalized}/` : normalized)

    if (verdict.ignored) {
      ignored = true
    } else if (verdict.unignored) {
      ignored = false
    }
  }

  return ignored
}

/**
 * The rules of the tree rooted at `base`; nothing above it is read, because that `.gitignore`
 * belongs to another tree. Each folder is parsed once, so a walk or a glob can ask about thousands
 * of paths without reopening the same file.
 */
export const createIgnoreLookup = (base: string): IgnoreLookup => {
  const folders = new Map<string, IgnoreRules | null>()
  const chains = new Map<string, IgnoreRules[]>()

  const rulesOf = (folder: string): IgnoreRules | null => {
    const known = folders.get(folder)

    if (known !== undefined) {
      return known
    }

    let rules: IgnoreRules | null = null
    const file = join(folder, '.gitignore')

    try {
      rules = existsSync(file) ? parseIgnoreFile(readFileSync(file, 'utf8'), folder) : null
    } catch {
      rules = null
    }

    folders.set(folder, rules)

    return rules
  }

  const chainTo = (folder: string): IgnoreRules[] => {
    const cached = chains.get(folder)

    if (cached) {
      return cached
    }

    const rest = relative(base, folder)

    if (isAbsolute(rest) || rest === '..' || rest.startsWith(`..${sep}`)) {
      chains.set(folder, [])

      return []
    }

    const chain: IgnoreRules[] = []
    let current = base
    const root = rulesOf(current)

    if (root) {
      chain.push(root)
    }

    for (const part of rest ? rest.split(/[\\/]+/) : []) {
      current = join(current, part)
      const local = rulesOf(current)

      if (local) {
        chain.push(local)
      }
    }

    chains.set(folder, chain)

    return chain
  }

  return (absolute, dir) => isIgnored(chainTo(dirname(absolute)), absolute, dir)
}
