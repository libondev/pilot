import type { NamedRoot } from '../../../shared/chat/workspace-labels.js'
import type { HookMatcherGroup } from '../../../shared/hooks/types.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, posix } from 'node:path'
import { mapWithConcurrency } from '../../../shared/core/concurrency.js'
import { isRecord } from '../../../shared/core/guards.js'
import { parseHooksFile } from '../../../shared/hooks/config-schema.js'
import { isLocalConnectionId, localConnectionId } from '../../../shared/workspace/connections.js'
import { parseFrontmatter } from '../frontmatter.js'
import { logWarn } from '../log.js'
import { markdownFilesIn } from '../markdown.js'
import { isMissingFsError, joinLocationPath } from '../workspace/locations.js'
import { workspaceBackend } from '../workspace/registry.js'
import { hasSessionHooks, setSessionHooks } from './session-hooks.js'
import { isRootTrusted } from './store.js'

type DirEntry = {
  kind: 'commands' | 'skills'
  dir: string
  connectionId: ConnectionId
}

const remoteReadMaxBytes = 4 * 1024 * 1024

const markdownContents = async (entry: DirEntry): Promise<{ file: string; content: string }[]> => {
  if (isLocalConnectionId(entry.connectionId)) {
    return markdownFilesIn(entry.dir).flatMap((file) => {
      try {
        return [{ file, content: readFileSync(file, 'utf8') }]
      } catch (error) {
        logWarn('hooks', `skipped ${file}: frontmatter could not be read`, error)
        return []
      }
    })
  }

  const backend = workspaceBackend(entry.connectionId)
  let items

  try {
    items = await backend.fs.list({ connectionId: entry.connectionId, path: entry.dir })
  } catch (error) {
    if (!isMissingFsError(error)) {
      logWarn('hooks', `skipped ${entry.dir}: could not list markdown`, error)
    }

    return []
  }

  const files = items
    .filter((item) => item.type === 'file' && item.name.toLowerCase().endsWith('.md'))
    .map((item) => posix.join(entry.dir, item.name))
    .sort()
  const contents = await mapWithConcurrency(files, 8, async (file) => {
    try {
      const content = await backend.fs.readFile(
        { connectionId: entry.connectionId, path: file },
        { maxBytes: remoteReadMaxBytes },
      )

      return { file, content: content.toString('utf8') }
    } catch (error) {
      logWarn('hooks', `skipped ${file}: frontmatter could not be read`, error)
      return null
    }
  })

  return contents.filter((item): item is { file: string; content: string } => item !== null)
}

const fileBaseName = (connectionId: ConnectionId, path: string) =>
  isLocalConnectionId(connectionId) ? basename(path) : posix.basename(path)

/** Skills and commands can declare session-scoped hooks in their frontmatter. */
export const registerFrontmatterHooks = async (
  sessionId: string,
  roots: readonly NamedRoot[],
): Promise<void> => {
  if (hasSessionHooks(sessionId)) {
    return
  }

  const dirs: DirEntry[] = []
  const seen = new Set<string>()
  const addDir = (entry: DirEntry) => {
    const key = `${entry.connectionId}\u0000${entry.dir}`

    if (seen.has(key)) {
      return
    }

    seen.add(key)
    dirs.push(entry)
  }
  const home = homedir()

  // The user's own layer needs no trust: it is theirs whatever workspace is open
  addDir({
    kind: 'commands',
    dir: join(home, '.agents', 'commands'),
    connectionId: localConnectionId,
  })
  addDir({ kind: 'skills', dir: join(home, '.agents', 'skills'), connectionId: localConnectionId })

  // A workspace-declared hook follows the same trust gate as project hooks and runs on its connection
  for (const root of roots) {
    if (!isRootTrusted(root.connectionId, root.path)) {
      continue
    }

    addDir({
      kind: 'commands',
      dir: joinLocationPath(root.connectionId, root.path, '.agents', 'commands'),
      connectionId: root.connectionId,
    })
    addDir({
      kind: 'skills',
      dir: joinLocationPath(root.connectionId, root.path, '.agents', 'skills'),
      connectionId: root.connectionId,
    })
  }

  const entries = await mapWithConcurrency(dirs, 4, async (dirEntry) => {
    const found: { id: string; groups: HookMatcherGroup[] }[] = []

    for (const { file, content } of await markdownContents(dirEntry)) {
      let frontmatter: Record<string, unknown>

      try {
        frontmatter = parseFrontmatter<Record<string, unknown>>(content).frontmatter
      } catch (error) {
        logWarn('hooks', `skipped ${file}: frontmatter could not be read`, error)
        continue
      }

      const declared = frontmatter.hooks

      if (!isRecord(declared)) {
        continue
      }

      const parsed = parseHooksFile({ hooks: declared }, 'skill')
      const dirName = fileBaseName(dirEntry.connectionId, dirEntry.dir)
      const fileName = fileBaseName(dirEntry.connectionId, file)
      const prefix = `${dirEntry.kind}:${dirName}:${fileName.replace(/[^A-Za-z0-9_.-]/g, '_')}`
      const groups: HookMatcherGroup[] = []

      for (const [event, eventGroups] of Object.entries(parsed.config.hooks)) {
        for (const [index, group] of eventGroups.entries()) {
          const groupId = `${prefix}:${event}:${index}`

          for (const [handlerIndex, handler] of group.hooks.entries()) {
            if (handler.once === true) {
              handler.onceKey = `${groupId}:${handlerIndex}`
            }
          }

          groups.push({ ...group, id: groupId, connectionId: dirEntry.connectionId })
        }
      }

      for (const warning of parsed.warnings) {
        logWarn('hooks', `${file}: ${warning}`)
      }

      if (groups.length) {
        found.push({ id: prefix, groups })
      }
    }

    return found
  })

  setSessionHooks(sessionId, entries.flat())
}
