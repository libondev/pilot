import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { posix } from 'node:path'
import { isIgnored, parseIgnoreFile, type IgnoreRules } from '../git-ignore.js'
import { workspaceBackend } from './registry.js'

/** Applies an ancestor chain weakest first; a later rule's negation clears an earlier ignore. */
export const isIgnoredByRules = (
  rules: readonly IgnoreRules[],
  absolute: string,
  dir: boolean,
): boolean => isIgnored(rules, absolute, dir, 'posix')

/** Remote equivalent of the local `.gitignore` chain, read through the workspace backend. */
export const createRemoteIgnoreLookup = (connectionId: ConnectionId, base: string) => {
  const root = posix.normalize(base)
  const folders = new Map<string, IgnoreRules | null>()
  const chains = new Map<string, IgnoreRules[]>()
  const backend = workspaceBackend(connectionId)

  const rulesOf = async (folder: string): Promise<IgnoreRules | null> => {
    const known = folders.get(folder)

    if (known !== undefined) {
      return known
    }

    let rules: IgnoreRules | null = null

    try {
      const content = await backend.fs.readFile(
        { connectionId, path: posix.join(folder, '.gitignore') },
        { maxBytes: 1024 * 1024 },
      )

      rules = parseIgnoreFile(content.toString('utf8'), folder)
    } catch {
      // missing or unreadable .gitignore
    }

    folders.set(folder, rules)
    return rules
  }

  const chainTo = async (folder: string): Promise<IgnoreRules[]> => {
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
      (rule): rule is IgnoreRules => rule !== null,
    )

    chains.set(folder, chain)
    return chain
  }

  return async (absolute: string, dir: boolean): Promise<boolean> => {
    const rules = await chainTo(posix.dirname(absolute))

    return isIgnoredByRules(rules, absolute, dir)
  }
}
