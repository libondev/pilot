import type { Agent, AgentRow } from '../../shared/agents/profile.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import type { ConnectionId, WorkspaceLocation } from '../../shared/workspace/connections.js'
import { ipcMain, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, sep } from 'node:path'
import { emptyAgentProfile, fallbackAgentId, isAgentId } from '../../shared/agents/profile.js'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import {
  parseSettingsWorkspaces,
  settingsWorkspaceLocations,
} from '../../shared/settings/workspaces.js'
import { writeTextAtomically } from '../../shared/storage/json-file.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { parseAgentDocument, parseAgentInput, serializeAgentDocument } from './agents-file.js'
import { broadcastToWindows } from './broadcast.js'
import { builtinAgentsDir } from './builtin-assets.js'
import { markdownFilesIn, markdownStem } from './markdown.js'
import { sourceChain, workspaceSources } from './source-chain.js'
import { isInside } from './tools/paths.js'
import {
  joinLocationPath,
  locationOfPathInContainers,
  normalizeLocationPath,
  readLocationText,
  statLocation,
} from './workspace/locations.js'
import { workspaceBackend } from './workspace/registry.js'
import { revealPathOf } from './workspace/reveal.js'

/**
 * Agents are markdown files, discovered the way skills and commands are: a workspace's own
 * `.agents/agents`, then the user's `~/.agents/agents`, then the ones shipped with the app. The first
 * file with an id wins, so a repository can override a global agent without editing it.
 */

const globalAgentsDir = () => join(homedir(), '.agents', 'agents')

const agentDirOf = (root: WorkspaceLocation) =>
  joinLocationPath(root.connectionId ?? localConnectionId, root.path, '.agents', 'agents')

const textOf = async (connectionId: ConnectionId, path: string): Promise<string> => {
  if (isLocalConnectionId(connectionId)) {
    return readFileSync(path, 'utf8')
  }

  const content = await readLocationText({ connectionId, path }, { maxBytes: 4 * 1024 * 1024 })

  if (content === null) {
    throw new Error(`${path} could not be read.`)
  }

  return content
}

const readRow = async (
  path: string,
  source: AgentRow['source'],
  workspace: AgentRow['workspace'],
  writable: boolean,
  connectionId: ConnectionId = localConnectionId,
): Promise<AgentRow> => {
  const identity = { path, source, workspace, writable }

  try {
    const text = await textOf(connectionId, path)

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

const markdownFilesAt = async (connectionId: ConnectionId, dir: string): Promise<string[]> => {
  if (isLocalConnectionId(connectionId)) {
    return markdownFilesIn(dir)
  }

  try {
    const entries = await workspaceBackend(connectionId).fs.list({ connectionId, path: dir })

    return entries
      .filter((entry) => entry.type === 'file' && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => posix.join(dir, entry.name))
  } catch {
    return []
  }
}

const rowsIn = async (
  dir: string,
  source: AgentRow['source'],
  workspace: AgentRow['workspace'],
  writable: boolean,
  connectionId: ConnectionId,
): Promise<AgentRow[]> => {
  const files = await markdownFilesAt(connectionId, dir)

  return Promise.all(files.map((file) => readRow(file, source, workspace, writable, connectionId)))
}

/**
 * Every agent visible to these workspaces, the nearest first: each workspace's own files, then the
 * user's global ones, then the build's. Two files that claim one id are one agent.
 */
const agentsFor = async (workspaces: readonly SettingsWorkspace[]): Promise<AgentRow[]> => {
  const sources = sourceChain({
    winner: 'first',
    local: workspaceSources(workspaces, agentDirOf),
    globalDir: globalAgentsDir(),
    builtinDir: builtinAgentsDir(),
  })
  const lists = await Promise.all(
    sources.map((source) => {
      // Agents have no imported layer; a source that names one was not built by this caller.
      if (source.layer === 'imported') {
        return Promise.resolve<AgentRow[]>([])
      }

      return rowsIn(
        source.path,
        source.layer,
        source.workspace ?? null,
        source.layer !== 'builtin',
        source.connectionId ?? localConnectionId,
      )
    }),
  )
  const rows = lists.flat()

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
export const agentFor = async (
  roots: readonly NamedRoot[],
  id: string | null | undefined,
): Promise<AgentRow | null> => {
  if (!id) {
    return null
  }

  const workspaces = roots.map((root) => ({
    id: `${root.connectionId}:${root.path}`,
    name: root.path,
    roots: [root.path],
    locations: [{ connectionId: root.connectionId, path: root.path }],
  }))
  const row = (await agentsFor(workspaces)).find(
    (entry) => entry.id === id && !entry.error && !entry.shadowedBy,
  )

  return row ?? null
}

/**
 * The path from the window is checked to be a markdown file in the user's own directory or a
 * workspace's `.agents/agents`, rather than trusted.
 */
const ensureWritable = (path: string): WorkspaceLocation => {
  if (!path.toLowerCase().endsWith('.md')) {
    throw new Error(`${path} is not an agent file this app may write.`)
  }

  const location = locationOfPathInContainers(path)

  if (!isLocalConnectionId(location.connectionId)) {
    const normalized = posix.normalize(path)

    if (!normalized.includes('/.agents/agents/')) {
      throw new Error(`${path} is not an agent file this app may write.`)
    }

    return { connectionId: location.connectionId, path: normalized }
  }

  const target = canonicalPath(path)
  const base = canonicalPath(globalAgentsDir())
  const allowed =
    target === base ||
    target.startsWith(`${base}${sep}`) ||
    target.includes(`${sep}.agents${sep}agents${sep}`)

  if (!allowed) {
    throw new Error(`${path} is not an agent file this app may write.`)
  }

  return { connectionId: localConnectionId, path: target }
}

/** The global folder is the user's own; anything else this app may write is a workspace file. */
const sourceOf = (location: WorkspaceLocation): AgentRow['source'] => {
  if (!isLocalConnectionId(location.connectionId)) {
    return 'workspace'
  }

  return isInside(globalAgentsDir(), location.path) ? 'global' : 'workspace'
}

const rowForPath = (
  path: string,
  connectionId: ConnectionId = localConnectionId,
  source: AgentRow['source'] = sourceOf({ connectionId, path }),
  workspace: AgentRow['workspace'] = null,
): Promise<AgentRow> => readRow(path, source, workspace, true, connectionId)

/** The folder a new agent is written to: the user's own, or the first folder of a chosen workspace. */
const createDirOf = async (
  workspace: SettingsWorkspace | null,
): Promise<{
  dir: string
  connectionId: ConnectionId
  workspace: AgentRow['workspace']
}> => {
  if (!workspace) {
    return { dir: globalAgentsDir(), connectionId: localConnectionId, workspace: null }
  }

  for (const root of settingsWorkspaceLocations(workspace)) {
    if (isLocalConnectionId(root.connectionId)) {
      const target = canonicalPath(root.path)

      if (statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
        return {
          dir: agentDirOf({ connectionId: localConnectionId, path: target }),
          connectionId: localConnectionId,
          workspace: { id: workspace.id, name: workspace.name },
        }
      }

      continue
    }

    const location = { connectionId: root.connectionId, path: posix.normalize(root.path) }
    const info = await statLocation(location)

    if (info?.type === 'dir') {
      return {
        dir: agentDirOf(location),
        connectionId: location.connectionId,
        workspace: { id: workspace.id, name: workspace.name },
      }
    }
  }

  throw new AppError('agents.workspaceMissing')
}

const uniquePath = (name: string, dir: string, connectionId: ConnectionId) => {
  const id = randomUUID()
  const stem =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'agent'

  return joinLocationPath(connectionId, dir, `${stem}-${id.slice(0, 8)}.md`)
}

/**
 * A save keeps the frontmatter keys this build does not know, so an agent written by a later version
 * loses its comments on a rewrite but not its configuration.
 */
const saveAgent = async (path: string, value: unknown): Promise<AgentRow> => {
  const location = ensureWritable(path)
  const target = normalizeLocationPath(location)
  const agent: Agent = parseAgentInput(value, target)
  const existing = await readLocationText(location, { maxBytes: 4 * 1024 * 1024 })
  const extra = existing ? parseAgentDocument(existing, target).extra : {}
  const text = serializeAgentDocument(agent, extra)

  if (isLocalConnectionId(location.connectionId)) {
    writeTextAtomically(target, text)
  } else {
    await workspaceBackend(location.connectionId).fs.writeFile(
      location,
      Buffer.from(text, 'utf8'),
      { preserveMode: true },
    )
  }

  return rowForPath(target, location.connectionId)
}

const createAgent = async (value: unknown, target: unknown): Promise<AgentRow> => {
  const isGlobal = target === null || target === undefined
  const workspace = isGlobal ? null : (parseSettingsWorkspaces([target])[0] ?? null)

  // A target that arrived but cannot be read is an error: falling back to the global folder would
  // write the file somewhere the user did not choose
  if (!isGlobal && !workspace) {
    throw new AppError('agents.workspaceMissing')
  }

  const { dir, connectionId, workspace: owner } = await createDirOf(workspace)
  const name =
    isRecord(value) && typeof value.name === 'string' && value.name.trim()
      ? value.name.trim().slice(0, 120)
      : 'New agent'
  const path = uniquePath(name, dir, connectionId)
  const agent = parseAgentInput(value, path)
  // A fresh file gets a generated id unless the form already carried one; either way the file owns it
  const id = isRecord(value) && isAgentId(value.id) ? value.id : randomUUID()
  const text = serializeAgentDocument({ ...agent, id })
  const location = { connectionId, path }

  if (isLocalConnectionId(connectionId)) {
    mkdirSync(dir, { recursive: true })
    writeTextAtomically(path, text)
  } else {
    await workspaceBackend(connectionId).fs.mkdir(location, { recursive: true })
    await workspaceBackend(connectionId).fs.writeFile(location, Buffer.from(text, 'utf8'), {
      createMode: 0o644,
      preserveMode: false,
    })
  }

  return rowForPath(path, connectionId, owner ? 'workspace' : 'global', owner)
}

const deleteAgent = async (path: string) => {
  const location = locationOfPathInContainers(path)

  if (!isLocalConnectionId(location.connectionId)) {
    throw new Error(`${path} is not an agent file this app may delete.`)
  }

  const target = canonicalPath(location.path)
  const base = canonicalPath(globalAgentsDir())

  // Only the user's own file is the app's to delete: a workspace file belongs to the repository
  if (!target.startsWith(`${base}${sep}`)) {
    throw new Error(`${path} is not an agent file this app may delete.`)
  }

  if (existsSync(target) && statSync(target).isFile()) {
    await shell.trashItem(target)
  }
}

const announce = () => broadcastToWindows(ipcChannels.agents.changed, null)

export const registerAgents = () => {
  ipcMain.handle(ipcChannels.agents.list, async (_event, workspaces: unknown) =>
    agentsFor(parseSettingsWorkspaces(workspaces)),
  )

  ipcMain.handle(ipcChannels.agents.save, async (_event, path: unknown, agent: unknown) => {
    if (typeof path !== 'string' || !path) {
      throw new Error('An agent file path is required.')
    }

    const row = await saveAgent(path, agent)

    announce()

    return row
  })

  ipcMain.handle(ipcChannels.agents.create, async (_event, agent: unknown, workspace: unknown) => {
    const row = await createAgent(agent, workspace)

    announce()

    return row
  })

  ipcMain.handle(ipcChannels.agents.delete, async (_event, path: unknown) => {
    if (typeof path !== 'string' || !path) {
      throw new Error('An agent file path is required.')
    }

    await deleteAgent(path)
    announce()
  })

  // The file is opened in whatever editor the machine uses; the settings form stays available
  ipcMain.handle(ipcChannels.agents.open, (_event, path: unknown) => {
    if (typeof path === 'string' && path) {
      const target = revealPathOf(path)

      if (target) {
        void shell.openPath(target)
      }
    }
  })
}
