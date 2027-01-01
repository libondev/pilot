import type {
  CommandRow,
  CommandScope,
  CommandSourceInfo,
  CommandTemplate,
} from '../../shared/commands/commands.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import type { ConnectionId } from '../../shared/workspace/connections.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { nameWorkspaceRoots, type NamedRoot } from '../../shared/chat/workspace-labels.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { markdownStem } from '../../shared/core/file-name.js'
import { messageOf } from '../../shared/core/guards.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { settingsWorkspaceRoots } from '../../shared/settings/workspaces.js'
import { localConnectionId } from '../../shared/workspace/connections.js'
import { builtinCommandsDir } from './builtin-assets.js'
import { parseFrontmatter } from './frontmatter.js'
import { enabledPathSources } from './path-sources.js'
import { sourceChain } from './source-chain.js'
import {
  addGatePath,
  createGateCache,
  isMissingFsError,
  joinLocationPath,
  normalizeConnectionPath,
  readLocationText,
  statLocation,
  type GatePaths,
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

const isMarkdown = (name: string) => name.toLowerCase().endsWith('.md')

const walkCommandSource = async (
  connectionId: ConnectionId,
  dir: string,
  scope: CommandScope,
  namespace: string,
  depth: number,
  gatePaths: GatePaths,
): Promise<CommandTemplate[]> => {
  addGatePath(gatePaths, connectionId, dir)
  let entries

  try {
    entries = await workspaceBackend(connectionId).fs.list({ connectionId, path: dir })
  } catch (error) {
    if (isMissingFsError(error)) {
      return []
    }

    throw error
  }

  const sorted = [...entries].sort((left, right) => left.name.localeCompare(right.name))
  const groups = await mapWithConcurrency(sorted, 8, async (entry) => {
    const absolute = joinLocationPath(connectionId, dir, entry.name)

    if (entry.type === 'dir') {
      if (entry.name.startsWith('.') || depth >= MAX_DEPTH) {
        return []
      }

      return walkCommandSource(
        connectionId,
        absolute,
        scope,
        namespace ? `${namespace}:${entry.name}` : entry.name,
        depth + 1,
        gatePaths,
      )
    }

    if (entry.type !== 'file' || !isMarkdown(entry.name)) {
      return []
    }

    addGatePath(gatePaths, connectionId, absolute)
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

const readCommandSource = async (
  connectionId: ConnectionId,
  path: string,
  scope: CommandScope,
  gatePaths: GatePaths,
): Promise<CommandTemplate[]> => {
  const normalized = normalizeConnectionPath(connectionId, path)
  addGatePath(gatePaths, connectionId, normalized)
  const info = await statLocation({ connectionId, path: normalized })

  if (!info) {
    return []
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

  return walkCommandSource(connectionId, normalized, scope, '', 0, gatePaths)
}

const enabledCommandSources = () => enabledPathSources(settingsKeys.commands.files)

const commandCache = createGateCache<CommandTemplate[]>({ cap: 32 })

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

  return commandCache.get(cacheKey, async () => {
    const found = new Map<string, CommandTemplate>()
    const gatePaths: GatePaths = new Map()

    for (const source of sources) {
      const connectionId = source.connectionId ?? localConnectionId

      for (const template of await readCommandSource(
        connectionId,
        source.path,
        source.layer,
        gatePaths,
      )) {
        found.set(template.name, template)
      }
    }

    const rows = [...found.values()].sort((left, right) => left.name.localeCompare(right.name))

    return { value: rows, gatePaths }
  })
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
      try {
        const templates = await readCommandSource(localConnectionId, path, 'imported', new Map())

        return { path, names: [...new Set(templates.map((template) => template.name))] }
      } catch (error) {
        return { path, names: [], error: messageOf(error) }
      }
    }),
  )
