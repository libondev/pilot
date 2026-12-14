import type { Agent, AgentRow } from '../../shared/agents/profile.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import { ipcMain, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { emptyAgentProfile, fallbackAgentId, isAgentId } from '../../shared/agents/profile.js'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { parseSettingsWorkspaces } from '../../shared/settings/workspaces.js'
import { writeTextAtomically } from '../../shared/storage/json-file.js'
import { parseAgentDocument, parseAgentInput, serializeAgentDocument } from './agents-file.js'
import { broadcastToWindows } from './broadcast.js'
import { builtinAgentsDir } from './builtin-assets.js'
import { markdownFilesIn, markdownStem } from './markdown.js'
import { sourceChain, workspaceSources } from './source-chain.js'
import { isInside } from './tools/paths.js'

/**
 * Agents are markdown files, discovered the way skills and commands are: a workspace's own
 * `.agents/agents`, then the user's `~/.agents/agents`, then the ones shipped with the app. The first
 * file with an id wins, so a repository can override a global agent without editing it.
 */

const globalAgentsDir = () => join(homedir(), '.agents', 'agents')

const agentDirOf = (root: string) => join(root, '.agents', 'agents')

const readRow = (
  path: string,
  source: AgentRow['source'],
  workspace: AgentRow['workspace'],
  writable: boolean,
): AgentRow => {
  const identity = { path, source, workspace, writable }

  try {
    const text = readFileSync(path, 'utf8')

    return { ...parseAgentDocument(text, path).agent, ...identity }
  } catch (error) {
    // A file that exists but cannot be read is listed so the page can say why, not silently dropped
    return {
      id: fallbackAgentId(path),
      name: markdownStem(path),
      description: '',
      model: null,
      prompt: '',
      profile: emptyAgentProfile(),
      ...identity,
      error: messageOf(error),
    }
  }
}

const rowsIn = (
  dir: string,
  source: AgentRow['source'],
  workspace: AgentRow['workspace'],
  writable: boolean,
): AgentRow[] => markdownFilesIn(dir).map((file) => readRow(file, source, workspace, writable))

/**
 * Every agent visible to these workspaces, the nearest first: each workspace's own files, then the
 * user's global ones, then the build's. Two files that claim one id are one agent.
 */
const agentsFor = (workspaces: readonly SettingsWorkspace[]): AgentRow[] => {
  const rows = sourceChain({
    winner: 'first',
    local: workspaceSources(workspaces, agentDirOf),
    globalDir: globalAgentsDir(),
    builtinDir: builtinAgentsDir(),
  }).flatMap((source) => {
    // Agents have no imported layer; a source that names one was not built by this caller.
    if (source.layer === 'imported') {
      return []
    }

    return rowsIn(source.path, source.layer, source.workspace ?? null, source.layer !== 'builtin')
  })

  // Rows are already in precedence order, so the first file to claim an id is the one a conversation
  // resolves; the others stay listed, marked.
  const winners = new Map<string, string>()

  return rows.map((row) => {
    const winner = winners.get(row.id)

    if (winner) {
      return { ...row, shadowedBy: winner }
    }

    winners.set(row.id, row.path)

    return row
  })
}

/** The agent a conversation names, resolved against the folders that conversation runs in. */
export const agentFor = (
  roots: readonly string[],
  id: string | null | undefined,
): AgentRow | null => {
  if (!id) {
    return null
  }

  const workspaces = roots.map((path) => ({ id: path, name: path, roots: [path] }))
  const row = agentsFor(workspaces).find(
    (entry) => entry.id === id && !entry.error && !entry.shadowedBy,
  )

  return row ?? null
}

/**
 * The path from the window is checked to be a markdown file in the user's own directory or a
 * workspace's `.agents/agents`, rather than trusted.
 */
const isWritable = (path: string) => {
  if (!path.toLowerCase().endsWith('.md')) {
    return false
  }

  const target = canonicalPath(path)
  const base = canonicalPath(globalAgentsDir())

  return (
    target === base ||
    target.startsWith(`${base}${sep}`) ||
    target.includes(`${sep}.agents${sep}agents${sep}`)
  )
}

const ensureWritable = (path: string) => {
  if (!isWritable(path)) {
    throw new Error(`${path} is not an agent file this app may write.`)
  }
}

/** The global folder is the user's own; anything else this app may write is a workspace file. */
const sourceOf = (path: string): AgentRow['source'] =>
  isInside(globalAgentsDir(), path) ? 'global' : 'workspace'

const rowForPath = (
  path: string,
  source: AgentRow['source'] = sourceOf(path),
  workspace: AgentRow['workspace'] = null,
): AgentRow => readRow(path, source, workspace, true)

/** The folder a new agent is written to: the user's own, or the first folder of a chosen workspace. */
const createDirOf = (
  workspace: SettingsWorkspace | null,
): { dir: string; workspace: AgentRow['workspace'] } => {
  if (!workspace) {
    return { dir: globalAgentsDir(), workspace: null }
  }

  for (const root of workspace.roots) {
    const target = canonicalPath(root)

    if (statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
      return {
        dir: agentDirOf(target),
        workspace: { id: workspace.id, name: workspace.name },
      }
    }
  }

  throw new AppError('agents.workspaceMissing')
}

const uniquePath = (name: string, dir: string): string => {
  const id = randomUUID()
  const stem =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'agent'

  return join(dir, `${stem}-${id.slice(0, 8)}.md`)
}

/**
 * A save keeps the frontmatter keys this build does not know, so an agent written by a later version
 * loses its comments on a rewrite but not its configuration.
 */
const saveAgent = (path: string, value: unknown): AgentRow => {
  ensureWritable(path)

  const agent: Agent = parseAgentInput(value, path)
  const extra = existsSync(path) ? parseAgentDocument(readFileSync(path, 'utf8'), path).extra : {}

  writeTextAtomically(path, serializeAgentDocument(agent, extra))

  return rowForPath(path)
}

const createAgent = (value: unknown, target: unknown): AgentRow => {
  const isGlobal = target === null || target === undefined
  const workspace = isGlobal ? null : (parseSettingsWorkspaces([target])[0] ?? null)

  // A target that arrived but cannot be read is an error: falling back to the global folder would
  // write the file somewhere the user did not choose
  if (!isGlobal && !workspace) {
    throw new AppError('agents.workspaceMissing')
  }

  const { dir, workspace: owner } = createDirOf(workspace)
  const name =
    isRecord(value) && typeof value.name === 'string' && value.name.trim()
      ? value.name.trim().slice(0, 120)
      : 'New agent'
  const path = uniquePath(name, dir)
  const agent = parseAgentInput(value, path)
  // A fresh file gets a generated id unless the form already carried one; either way the file owns it
  const id = isRecord(value) && isAgentId(value.id) ? value.id : randomUUID()

  mkdirSync(dir, { recursive: true })
  writeTextAtomically(path, serializeAgentDocument({ ...agent, id }))

  return rowForPath(path, owner ? 'workspace' : 'global', owner)
}

const deleteAgent = async (path: string) => {
  const target = canonicalPath(path)
  const base = canonicalPath(globalAgentsDir())

  // Only the user's own file is the app's to delete: a workspace file belongs to the repository
  if (!target.startsWith(`${base}${sep}`)) {
    throw new Error(`${path} is not an agent file this app may delete.`)
  }

  if (existsSync(path) && statSync(path).isFile()) {
    await shell.trashItem(path)
  }
}

const announce = () => broadcastToWindows(ipcChannels.agents.changed, null)

export const registerAgents = () => {
  ipcMain.handle(ipcChannels.agents.list, (_event, workspaces: unknown) =>
    agentsFor(parseSettingsWorkspaces(workspaces)),
  )

  ipcMain.handle(ipcChannels.agents.save, (_event, path: unknown, agent: unknown) => {
    if (typeof path !== 'string' || !path) {
      throw new Error('An agent file path is required.')
    }

    const row = saveAgent(resolve(path), agent)

    announce()

    return row
  })

  ipcMain.handle(ipcChannels.agents.create, (_event, agent: unknown, workspace: unknown) => {
    const row = createAgent(agent, workspace)

    announce()

    return row
  })

  ipcMain.handle(ipcChannels.agents.delete, async (_event, path: unknown) => {
    if (typeof path !== 'string' || !path) {
      throw new Error('An agent file path is required.')
    }

    await deleteAgent(resolve(path))
    announce()
  })

  // The file is opened in whatever editor the machine uses; the settings form stays available
  ipcMain.handle(ipcChannels.agents.open, (_event, path: unknown) => {
    if (typeof path === 'string' && path) {
      void shell.openPath(path)
    }
  })
}
