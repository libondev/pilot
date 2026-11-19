import type { NamedRoot } from '../../../shared/chat/workspace-roots.js'
import type { HookMatcherGroup } from '../../../shared/hooks/types.js'
import { parseFrontmatter } from '@earendil-works/pi-coding-agent'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { isRecord } from '../../../shared/core/guards.js'
import { parseHooksFile } from '../../../shared/hooks/config-schema.js'
import { logWarn } from '../log.js'
import { hasSessionHooks, setSessionHooks } from './session-hooks.js'
import { trustedRoots } from './store.js'

const markdownFiles = (dir: string): string[] => {
  if (!existsSync(dir)) {
    return []
  }

  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map((entry) => join(dir, entry.name))
}

/** Skills and commands can declare session-scoped hooks in their frontmatter. */
export const registerFrontmatterHooks = (sessionId: string, roots: readonly NamedRoot[]) => {
  if (hasSessionHooks(sessionId)) {
    return
  }

  const dirs: [string, string][] = []
  const home = homedir()

  // The user's own layer needs no trust: it is theirs whatever workspace is open
  dirs.push(['commands', join(home, '.agents', 'commands')])
  dirs.push(['skills', join(home, '.agents', 'skills')])

  // A workspace-declared hook is code execution, so it follows the same trust gate as project hooks
  const trusted = new Set(trustedRoots())

  for (const root of roots) {
    if (!trusted.has(resolve(root.path))) {
      continue
    }

    dirs.push(['commands', join(root.path, '.agents', 'commands')])
    dirs.push(['skills', join(root.path, '.agents', 'skills')])
  }

  const entries: { id: string; groups: HookMatcherGroup[] }[] = []

  for (const [kind, dir] of dirs) {
    for (const file of markdownFiles(dir)) {
      let frontmatter: Record<string, unknown>

      try {
        frontmatter = parseFrontmatter<Record<string, unknown>>(
          readFileSync(file, 'utf8'),
        ).frontmatter
      } catch (error) {
        logWarn('hooks', `skipped ${file}: frontmatter could not be read`, error)
        continue
      }

      const declared = frontmatter.hooks

      if (!isRecord(declared)) {
        continue
      }

      const parsed = parseHooksFile({ hooks: declared }, 'skill')
      const prefix = `${kind}:${basename(dir)}:${basename(file).replace(/[^A-Za-z0-9_.-]/g, '_')}`
      const groups: HookMatcherGroup[] = []

      for (const [event, eventGroups] of Object.entries(parsed.config.hooks)) {
        for (const [index, group] of eventGroups.entries()) {
          const groupId = `${prefix}:${event}:${index}`

          for (const [handlerIndex, handler] of group.hooks.entries()) {
            if (handler.once === true) {
              handler.onceKey = `${groupId}:${handlerIndex}`
            }
          }

          groups.push({ ...group, id: groupId })
        }
      }

      for (const warning of parsed.warnings) {
        logWarn('hooks', `${file}: ${warning}`)
      }

      if (groups.length) {
        entries.push({ id: prefix, groups })
      }
    }
  }

  setSessionHooks(sessionId, entries)
}
