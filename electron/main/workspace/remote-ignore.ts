import type { ConnectionId } from '../../../shared/workspace/connections.js'
import ignore from 'ignore'
import { posix } from 'node:path'
import { stripBom } from '../../../shared/core/text-format.js'
import { isMissingFsError } from './locations.js'
import { workspaceBackend } from './registry.js'

export type RemoteIgnoreRule = {
  base: string
  matcher: ReturnType<typeof ignore>
}

export const parseRemoteIgnoreRule = (content: string, base: string): RemoteIgnoreRule | null => {
  const text = stripBom(content)
  const hasRule = text.split(/\r?\n/).some((line) => line.trim() && !line.startsWith('#'))

  return hasRule ? { base, matcher: ignore().add(text) } : null
}

/** Applies an ancestor chain weakest first; a later rule's negation clears an earlier ignore. */
export const isIgnoredByRules = (
  rules: readonly RemoteIgnoreRule[],
  absolute: string,
  dir: boolean,
): boolean => {
  let ignored = false

  for (const rule of rules) {
    const rel = posix.relative(rule.base, absolute)

    if (!rel || rel === '..' || rel.startsWith('../') || posix.isAbsolute(rel)) {
      continue
    }

    const verdict = rule.matcher.test(dir ? `${rel}/` : rel)

    if (verdict.ignored) {
      ignored = true
    } else if (verdict.unignored) {
      ignored = false
    }
  }

  return ignored
}

/** Remote equivalent of the local `.gitignore` chain, read through the workspace backend. */
export const createRemoteIgnoreLookup = (connectionId: ConnectionId, base: string) => {
  const root = posix.normalize(base)
  const folders = new Map<string, RemoteIgnoreRule | null>()
  const chains = new Map<string, RemoteIgnoreRule[]>()
  const backend = workspaceBackend(connectionId)

  const rulesOf = async (folder: string): Promise<RemoteIgnoreRule | null> => {
    const known = folders.get(folder)

    if (known !== undefined) {
      return known
    }

    let rules: RemoteIgnoreRule | null = null

    try {
      const content = await backend.fs.readFile(
        { connectionId, path: posix.join(folder, '.gitignore') },
        { maxBytes: 1024 * 1024 },
      )

      rules = parseRemoteIgnoreRule(content.toString('utf8'), folder)
    } catch (error) {
      if (!isMissingFsError(error)) {
        rules = null
      }
    }

    folders.set(folder, rules)
    return rules
  }

  const chainTo = async (folder: string): Promise<RemoteIgnoreRule[]> => {
    const cached = chains.get(folder)

    if (cached) {
      return cached
    }

    const rest = posix.relative(root, folder)

    if (posix.isAbsolute(rest) || rest === '..' || rest.startsWith('../')) {
      chains.set(folder, [])
      return []
    }

    const dirs = [root]
    let current = root

    for (const part of rest ? rest.split('/') : []) {
      current = posix.join(current, part)
      dirs.push(current)
    }

    const chain = (await Promise.all(dirs.map(rulesOf))).filter(
      (rule): rule is RemoteIgnoreRule => rule !== null,
    )

    chains.set(folder, chain)
    return chain
  }

  return async (absolute: string, dir: boolean): Promise<boolean> => {
    const rules = await chainTo(posix.dirname(absolute))

    return isIgnoredByRules(rules, absolute, dir)
  }
}
