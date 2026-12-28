import type { AgentRow } from '../../shared/agents/profile.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import { ipcMain } from 'electron'
import { emptyAgentProfile, fallbackAgentId, isAgentId } from '../../shared/agents/profile.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { toggledOff } from '../../shared/settings/toggles.js'
import { parseAgentDocument, parseAgentInput, serializeAgentDocument } from './agents-file.js'
import { broadcastToWindows } from './broadcast.js'
import { builtinAgentsDir } from './builtin-assets.js'
import { createMarkdownCatalog } from './markdown-catalog.js'
import { markdownStem } from './markdown.js'
import { currentSettings } from './settings-store.js'

/**
 * Agents are markdown files, discovered the way skills and commands are: a workspace's own
 * `.agents/agents`, then the user's `~/.agents/agents`, then the ones shipped with the app. The first
 * file with an id wins, so a repository can override a global agent without editing it.
 */
const catalog = createMarkdownCatalog({
  kind: 'agent',
  article: 'an',
  subdir: 'agents',
  defaultName: 'New agent',
  builtinDir: builtinAgentsDir,
  isValidId: isAgentId,
  parseDocument: (text, path) => {
    const { agent, extra } = parseAgentDocument(text, path)

    return { entity: agent, extra }
  },
  parseInput: parseAgentInput,
  serializeDocument: serializeAgentDocument,
  fallbackEntity: (path) => ({
    id: fallbackAgentId(path),
    name: markdownStem(path),
    description: '',
    model: null,
    effort: null,
    prompt: '',
    profile: emptyAgentProfile(),
  }),
  disabled: (row) =>
    row.source === 'builtin' && toggledOff(currentSettings()[settingsKeys.agents.toggles], row.id),
})

/** All active (non-error, non-shadowed) agents visible to the given roots. */
export const agentsForRoots = (roots: readonly NamedRoot[]): Promise<AgentRow[]> =>
  catalog.activeForRoots(roots)

/** The agent a conversation names, resolved against the folders that conversation runs in. */
export const agentFor = (
  roots: readonly NamedRoot[],
  id: string | null | undefined,
): Promise<AgentRow | null> => catalog.findForRoots(roots, id)

const announce = () => broadcastToWindows(ipcChannels.agents.changed, null)

export const listAgents = (workspaces: unknown) => catalog.list(workspaces)

export const saveAgent = async (path: unknown, agent: unknown) => {
  const row = await catalog.save(path, agent)
  announce()
  return row
}

export const createAgent = async (agent: unknown, workspace: unknown) => {
  const row = await catalog.create(agent, workspace)
  announce()
  return row
}

export const removeAgent = async (path: unknown) => {
  await catalog.remove(path)
  announce()
}

export const registerAgents = () => {
  ipcMain.handle(ipcChannels.agents.list, (_event, workspaces: unknown) => listAgents(workspaces))

  ipcMain.handle(ipcChannels.agents.save, (_event, path: unknown, agent: unknown) =>
    saveAgent(path, agent),
  )

  ipcMain.handle(ipcChannels.agents.create, (_event, agent: unknown, workspace: unknown) =>
    createAgent(agent, workspace),
  )

  ipcMain.handle(ipcChannels.agents.delete, (_event, path: unknown) => removeAgent(path))

  ipcMain.handle(ipcChannels.agents.open, (_event, path: unknown) => {
    catalog.open(path)
  })
}
