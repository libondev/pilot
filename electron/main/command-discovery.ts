import type {
  CommandRow,
  CommandScope,
  CommandSourceInfo,
  CommandTemplate,
} from '../../shared/commands/commands.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import type { ConnectionId } from '../../shared/workspace/connections.js'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { nameWorkspaceRoots, type NamedRoot } from '../../shared/chat/workspace-labels.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { messageOf } from '../../shared/core/guards.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { settingsWorkspaceRoots } from '../../shared/settings/workspaces.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { builtinCommandsDir } from './builtin-assets.js'
import { parseFrontmatter } from './frontmatter.js'
import { markdownStem } from './markdown.js'
import { enabledPathSources } from './path-sources.js'
import { onPromptInputsInvalidated } from './prompt-invalidation.js'
import { sourceChain } from './source-chain.js'
import {
  dirnameLocationPath,
  isMissingFsError,
  joinLocationPath,
  normalizeConnectionPath,
  probeGateSignature,
  readLocationText,
} from './workspace/locations.js'
import { workspaceBackend } from './workspace/registry.js'

/**
 * Command discovery: where the `*.md` files live, what they are called, and which source wins.
 *
 * Folders are namespaces: `prompts/review/pr.md` becomes `/review:pr`, the same shape Claude Code
 * uses. The prefix applies to the folder part only — the leaf keeps its frontmatter `name` or file
 * stem.
 */

const MAX_DEPTH = 4

/** The first non-empty line stands in for a description the file does not declare. */
const descriptionOf = (body: string): string => {
  const line = body.split('\n').find((entry) => entry.trim())

  if (!line) {
    return ''
  }

  const trimmed = line.trim()

  return trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed
}

const parseTemplate = (
  filePath: string,
  content: string,
  scope: CommandScope,
): CommandTemplate | null => {
  let frontmatter: Record<string, unknown>
  let body: string

  try {
    const parsed = parseFrontmatter<Record<string, unknown>>(content)

    frontmatter = parsed.frontmatter
    body = parsed.body
  } catch {
    // A file with broken frontmatter is skipped rather than hiding the others
    return null
  }

  const declared = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : ''
  const name = declared || markdownStem(filePath)
  const description =
    typeof frontmatter.description === 'string' && frontmatter.description.trim()
      ? frontmatter.description.trim()
      : descriptionOf(body)

  return {
    name,
    description,
    content: body,
    path: filePath,
    source: scope,
  }
}

const readTemplate = async (
  filePath: string,
  scope: CommandScope,
): Promise<CommandTemplate | null> => {
  try {
    return parseTemplate(filePath, await readFile(filePath, 'utf-8'), scope)
  } catch {
    return null
  }
}

const isMarkdown = (name: string) => name.toLowerCase().endsWith('.md')

const walkSource = async (
  dir: string,
  scope: CommandScope,
  namespace: string,
  into: Map<string, CommandTemplate>,
  depth: number,
  gatePaths: Set<string>,
) => {
  gatePaths.add(normalizeConnectionPath(localConnectionId, dir))
  let entries

  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    const absolute = join(dir, entry.name)

    if (entry.isDirectory()) {
      // A folder deepens the namespace; dot folders and very deep nests are not commands anyone
      // went looking for
      if (!entry.name.startsWith('.') && depth < MAX_DEPTH) {
        await walkSource(
          absolute,
          scope,
          namespace ? `${namespace}:${entry.name}` : entry.name,
          into,
          depth + 1,
          gatePaths,
        )
      }

      continue
    }

    if (!entry.isFile() || !isMarkdown(entry.name)) {
      continue
    }

    gatePaths.add(normalizeConnectionPath(localConnectionId, absolute))
    const template = await readTemplate(absolute, scope)

    if (template) {
      // The namespace belongs to the name the user types, not just to the dedup key
      const name = namespace ? `${namespace}:${template.name}` : template.name

      into.set(name, { ...template, name })
    }
  }
}

/** A directory of commands (recursive), or a single one; anything unreadable contributes nothing. */
const readSource = async (
  path: string,
  scope: CommandScope,
  into: Map<string, CommandTemplate>,
  gatePaths: Set<string>,
) => {
  gatePaths.add(normalizeConnectionPath(localConnectionId, path))

  try {
    if ((await stat(path)).isFile()) {
      const template = isMarkdown(path) ? await readTemplate(path, scope) : null

      if (template) {
        into.set(template.name, template)
      }

      return
    }
  } catch {
    return
  }

  await walkSource(path, scope, '', into, 0, gatePaths)
}

const walkRemoteSource = async (
  connectionId: ConnectionId,
  dir: string,
  scope: CommandScope,
  namespace: string,
  depth: number,
): Promise<CommandTemplate[]> => {
  let entries

  try {
    entries = await workspaceBackend(connectionId).fs.list({ connectionId, path: dir })
  } catch (error) {
    if (isMissingFsError(error)) {
      return []
    }

    throw error
  }

  const groups = await mapWithConcurrency(entries, 8, async (entry) => {
    const absolute = posix.join(dir, entry.name)

    if (entry.type === 'dir') {
      if (entry.name.startsWith('.') || depth >= MAX_DEPTH) {
        return []
      }

      return walkRemoteSource(
        connectionId,
        absolute,
        scope,
        namespace ? `${namespace}:${entry.name}` : entry.name,
        depth + 1,
      )
    }

    if (entry.type !== 'file' || !isMarkdown(entry.name)) {
      return []
    }

    const content = await readLocationText(
      { connectionId, path: absolute },
      { maxBytes: 4 * 1024 * 1024 },
    )

    if (content === null) {
      return []
    }

    const template = parseTemplate(absolute, content, scope)

    if (!template) {
      return []
    }

    const name = namespace ? `${namespace}:${template.name}` : template.name

    return [{ ...template, name }]
  })

  return groups.flat()
}

const readRemoteSource = async (
  connectionId: ConnectionId,
  path: string,
  scope: CommandScope,
): Promise<CommandTemplate[]> => {
  const normalized = posix.normalize(path)
  let info

  try {
    info = await workspaceBackend(connectionId).fs.stat({ connectionId, path: normalized })
  } catch (error) {
    if (isMissingFsError(error)) {
      return []
    }

    throw error
  }

  if (info.type === 'file') {
    if (!isMarkdown(normalized)) {
      return []
    }

    const content = await readLocationText(
      { connectionId, path: normalized },
      { maxBytes: 4 * 1024 * 1024 },
    )

    if (content === null) {
      return []
    }

    const template = parseTemplate(normalized, content, scope)

    return template ? [template] : []
  }

  if (info.type !== 'dir') {
    return []
  }

  return walkRemoteSource(connectionId, normalized, scope, '', 0)
}

const enabledCommandSources = () => enabledPathSources(settingsKeys.commands.files)

type CommandCacheEntry = {
  gate: string
  gatePaths: Map<ConnectionId, Set<string>>
  rows: CommandTemplate[]
}

const commandCache = new Map<string, CommandCacheEntry>()
const commandCacheCap = 32

onPromptInputsInvalidated(() => commandCache.clear())

const addGatePath = (
  byConnection: Map<ConnectionId, Set<string>>,
  connectionId: ConnectionId,
  path: string,
) => {
  let paths = byConnection.get(connectionId)

  if (!paths) {
    paths = new Set()
    byConnection.set(connectionId, paths)
  }

  paths.add(normalizeConnectionPath(connectionId, path))
}

/**
 * Every `/` command the workspace chain offers, by name. A later source replaces an earlier one, so
 * the nearer file wins: a workspace's command beats the global one of the same name, and the primary
 * folder beats another folder's. The commands shipped with the app go first, so a user's file
 * overrides them.
 */
export const commandRows = async (
  roots: readonly NamedRoot[],
  // Injectable for tests; production always reads the real home
  home: string = homedir(),
): Promise<CommandTemplate[]> => {
  const sources = sourceChain({
    winner: 'last',
    local: roots.map((root) => ({
      path: joinLocationPath(root.connectionId, root.path, '.agents', 'commands'),
      connectionId: root.connectionId,
    })),
    globalDir: join(home, '.agents', 'commands'),
    builtinDir: builtinCommandsDir(),
    imported: enabledCommandSources(),
  })
  const cacheKey = JSON.stringify([
    home,
    sources.map((source) => [source.connectionId ?? '', source.path, source.layer]),
  ])
  const cached = commandCache.get(cacheKey)

  if (cached && (await probeGateSignature(cached.gatePaths)) === cached.gate) {
    return cached.rows
  }

  const found = new Map<string, CommandTemplate>()
  const gatePaths = new Map<ConnectionId, Set<string>>()

  for (const source of sources) {
    const connectionId = source.connectionId ?? localConnectionId
    addGatePath(gatePaths, connectionId, source.path)

    if (isLocalConnectionId(connectionId)) {
      const localPaths = gatePaths.get(connectionId)!
      await readSource(source.path, source.layer, found, localPaths)
    } else {
      for (const template of await readRemoteSource(connectionId, source.path, source.layer)) {
        addGatePath(gatePaths, connectionId, template.path)
        let current = dirnameLocationPath(connectionId, template.path)
        const base = normalizeConnectionPath(connectionId, source.path)

        while (current !== base && current.length >= base.length) {
          addGatePath(gatePaths, connectionId, current)
          const parent = dirnameLocationPath(connectionId, current)

          if (parent === current) {
            break
          }

          current = parent
        }

        found.set(template.name, template)
      }
    }
  }

  const rows = [...found.values()].sort((left, right) => left.name.localeCompare(right.name))

  if (commandCache.size >= commandCacheCap) {
    commandCache.clear()
  }

  commandCache.set(cacheKey, {
    gate: await probeGateSignature(gatePaths),
    gatePaths,
    rows,
  })

  return rows
}

/**
 * The settings page's list: the commands every workspace gets, then what each workspace's own
 * `.agents/commands` adds or overrides. Dedup is by real path, so a file two workspaces share is
 * listed once.
 */
export const allCommandRows = async (
  workspaces: readonly SettingsWorkspace[],
): Promise<CommandRow[]> => {
  const shared = await commandRows([])
  const rows: CommandRow[] = shared.map((row) => ({ ...row, workspace: null }))
  const seen = new Set(shared.map((row) => canonicalPath(row.path)))

  for (const workspace of workspaces) {
    const roots = nameWorkspaceRoots(settingsWorkspaceRoots(workspace))

    for (const row of await commandRows(roots)) {
      const path = normalizeConnectionPath(roots[0]?.connectionId ?? localConnectionId, row.path)

      if (seen.has(path)) {
        continue
      }

      seen.add(path)
      rows.push({ ...row, workspace: { id: workspace.id, name: workspace.name } })
    }
  }

  return rows
}

/** What the settings page shows per imported source: the commands it holds, or why it holds none. */
export const inspectCommandSources = (paths: readonly string[]): Promise<CommandSourceInfo[]> =>
  Promise.all(
    paths.map(async (path) => {
      const found = new Map<string, CommandTemplate>()

      try {
        await readSource(path, 'imported', found, new Set())

        return { path, names: [...found.keys()] }
      } catch (error) {
        return { path, names: [], error: messageOf(error) }
      }
    }),
  )
