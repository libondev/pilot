import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type {
  CommandRow,
  CommandScope,
  CommandSourceInfo,
  CommandTemplate,
} from '../../shared/commands/commands.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import { parseFrontmatter } from '@earendil-works/pi-coding-agent'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { isCommandAction } from '../../shared/commands/commands.js'
import { messageOf } from '../../shared/core/guards.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { builtinCommandsDir } from './builtin-assets.js'
import { enabledPathSources } from './path-sources.js'

/**
 * Command discovery: where the `*.md` files live, what they are called, and which source wins. No
 * Electron here, so the walk is testable without a window.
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

const readTemplate = (filePath: string, scope: CommandScope): CommandTemplate | null => {
  let frontmatter: Record<string, unknown>
  let body: string

  try {
    const parsed = parseFrontmatter<Record<string, unknown>>(readFileSync(filePath, 'utf-8'))

    frontmatter = parsed.frontmatter
    body = parsed.body
  } catch {
    // A file with broken frontmatter is skipped rather than hiding the others
    return null
  }

  const declared = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : ''
  const name = declared || basename(filePath).replace(/\.md$/i, '')
  const description =
    typeof frontmatter.description === 'string' && frontmatter.description.trim()
      ? frontmatter.description.trim()
      : descriptionOf(body)
  const action = isCommandAction(frontmatter.action) ? frontmatter.action : undefined

  return {
    name,
    description,
    content: body,
    path: filePath,
    source: scope,
    ...(action ? { action } : {}),
  }
}

const isMarkdown = (name: string) => name.toLowerCase().endsWith('.md')

const walkSource = (
  dir: string,
  scope: CommandScope,
  namespace: string,
  into: Map<string, CommandTemplate>,
  depth: number,
) => {
  let entries

  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    const absolute = join(dir, entry.name)

    if (entry.isDirectory()) {
      // A folder deepens the namespace; dot folders and very deep nests are not commands anyone
      // went looking for
      if (!entry.name.startsWith('.') && depth < MAX_DEPTH) {
        walkSource(
          absolute,
          scope,
          namespace ? `${namespace}:${entry.name}` : entry.name,
          into,
          depth + 1,
        )
      }

      continue
    }

    if (!entry.isFile() || !isMarkdown(entry.name)) {
      continue
    }

    const template = readTemplate(absolute, scope)

    if (template) {
      // The namespace belongs to the name the user types, not just to the dedup key
      const name = namespace ? `${namespace}:${template.name}` : template.name

      into.set(name, { ...template, name })
    }
  }
}

/** A directory of commands (recursive), or a single one; anything unreadable contributes nothing. */
const readSource = (path: string, scope: CommandScope, into: Map<string, CommandTemplate>) => {
  try {
    if (statSync(path).isFile()) {
      const template = isMarkdown(path) ? readTemplate(path, scope) : null

      if (template) {
        into.set(template.name, template)
      }

      return
    }
  } catch {
    return
  }

  walkSource(path, scope, '', into, 0)
}

const enabledCommandSources = () => enabledPathSources(settingsKeys.commands.files)

/**
 * Every `/` command the workspace chain offers, by name. A later source replaces an earlier one, so
 * the nearer file wins: a workspace's command beats the global one of the same name, and the
 * primary folder beats another folder's. The commands shipped with the app go first, which makes
 * them the weakest — their files are the ones a user is meant to override. Instructions resolve the
 * same way.
 */
export const commandRows = (
  roots: readonly NamedRoot[],
  // Injectable for tests; production always reads the real home
  home: string = homedir(),
): CommandTemplate[] => {
  const found = new Map<string, CommandTemplate>()
  const sources: { path: string; scope: CommandScope }[] = [
    { path: builtinCommandsDir(), scope: 'builtin' },
    ...enabledCommandSources().map((path) => ({ path, scope: 'imported' as const })),
    { path: join(home, '.agents', 'commands'), scope: 'global' },
    ...[...roots].reverse().map((root) => ({
      path: join(root.path, '.agents', 'commands'),
      scope: 'workspace' as const,
    })),
  ]

  for (const source of sources) {
    if (existsSync(source.path)) {
      readSource(source.path, source.scope, found)
    }
  }

  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * The settings page's list: the commands every workspace gets, then what each workspace's own
 * `.agents/commands` adds or overrides. Dedup is by real path, so a file two workspaces share is
 * listed once and a workspace's copy of a shared name still appears as its own row.
 */
export const allCommandRows = (workspaces: readonly SettingsWorkspace[]): CommandRow[] => {
  const shared = commandRows([])
  const rows: CommandRow[] = shared.map((row) => ({ ...row, workspace: null }))
  const seen = new Set(shared.map((row) => canonicalPath(row.path)))

  for (const workspace of workspaces) {
    const roots = workspace.roots.map((path) => ({ label: basename(path), path }))

    for (const row of commandRows(roots)) {
      const path = canonicalPath(row.path)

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
export const inspectCommandSources = (paths: readonly string[]): CommandSourceInfo[] =>
  paths.map((path) => {
    const found = new Map<string, CommandTemplate>()

    try {
      readSource(path, 'imported', found)

      return { path, names: [...found.keys()] }
    } catch (error) {
      return { path, names: [], error: messageOf(error) }
    }
  })
