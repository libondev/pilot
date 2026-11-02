import ignore from 'ignore'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

/**
 * One tree's ignore rules: the `.gitignore` files from a base folder down, asked as a question
 * about a path. The `@` walk and the `find` tool both use this, so what they can see is one set of
 * files rather than two answers to the same question.
 *
 * A rule belongs to the file that wrote it, so each file gets its own matcher and the path is taken
 * relative to that file's folder. Deeper files come later in the chain — the order git resolves
 * them in, where the last opinion wins.
 */

type IgnoreRules = {
  base: string
  matcher: ReturnType<typeof ignore>
}

/** Answers "does this tree hide this path"; a folder is spelled with a trailing slash. */
export type IgnoreLookup = (absolute: string, dir: boolean) => boolean

/** A parsed `.gitignore`; null for a file that holds nothing but comments and blank lines. */
const parseIgnoreFile = (content: string, base: string): IgnoreRules | null => {
  // A Windows editor may save with a BOM, which `ignore` would read as part of the first pattern
  const text = content.replace(/^\uFEFF/, '')
  const hasRule = text.split(/\r?\n/).some((line) => line.trim() && !line.startsWith('#'))

  return hasRule ? { base, matcher: ignore().add(text) } : null
}

const toPosix = (value: string) => value.split(/[\\/]+/).join('/')

/** Whether the chain excludes a path; `build/` matches only a folder, `build` matches either. */
const isIgnored = (rules: readonly IgnoreRules[], absolute: string, dir: boolean): boolean => {
  let ignored = false

  for (const rule of rules) {
    const rel = relative(rule.base, absolute)

    // Another volume, or outside the folder these rules were read from
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
      continue
    }

    const verdict = rule.matcher.test(dir ? `${toPosix(rel)}/` : toPosix(rel))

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
      // An unreadable file hides nothing beyond what the rest of the chain says
      rules = null
    }

    folders.set(folder, rules)

    return rules
  }

  /** The chain from `base` down to the folder, in the order git reads those files. */
  const chainTo = (folder: string): IgnoreRules[] => {
    const rest = relative(base, folder)

    if (isAbsolute(rest) || rest === '..' || rest.startsWith(`..${sep}`)) {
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

    return chain
  }

  return (absolute, dir) => isIgnored(chainTo(dirname(absolute)), absolute, dir)
}
