import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { SquadRow } from '../../shared/squads/squad.js'
import { ipcMain } from 'electron'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { toggledOff } from '../../shared/settings/toggles.js'
import { defaultSquadMaxWakeups, fallbackSquadId, isSquadId } from '../../shared/squads/squad.js'
import { broadcastToWindows } from './broadcast.js'
import { builtinSquadsDir } from './builtin-assets.js'
import { createMarkdownCatalog } from './markdown-catalog.js'
import { markdownStem } from './markdown.js'
import { currentSettings } from './settings-store.js'
import { parseSquadDocument, parseSquadInput, serializeSquadDocument } from './squads-file.js'

const catalog = createMarkdownCatalog({
  kind: 'squad',
  article: 'a',
  subdir: 'squads',
  defaultName: 'New squad',
  builtinDir: builtinSquadsDir,
  isValidId: isSquadId,
  parseDocument: (text, path) => {
    const { squad, extra } = parseSquadDocument(text, path)

    return { entity: squad, extra }
  },
  parseInput: parseSquadInput,
  serializeDocument: serializeSquadDocument,
  fallbackEntity: (path) => ({
    id: fallbackSquadId(path),
    name: markdownStem(path),
    description: '',
    leaderId: null,
    members: [],
    peerCommunication: true,
    maxWakeups: defaultSquadMaxWakeups,
    prompt: '',
  }),
  workspaceMissingError: 'squads.workspaceMissing',
  disabled: (row) =>
    row.source === 'builtin' && toggledOff(currentSettings()[settingsKeys.squads.toggles], row.id),
})

export const squadFor = (
  roots: readonly NamedRoot[],
  id: string | null | undefined,
): Promise<SquadRow | null> => catalog.findForRoots(roots, id)

const announce = () => broadcastToWindows(ipcChannels.squads.changed, null)

export const listSquads = (workspaces: unknown) => catalog.list(workspaces)

export const saveSquad = async (path: unknown, squad: unknown) => {
  const row = await catalog.save(path, squad)
  announce()
  return row
}

export const createSquad = async (squad: unknown, workspace: unknown) => {
  const row = await catalog.create(squad, workspace)
  announce()
  return row
}

export const removeSquad = async (path: unknown) => {
  await catalog.remove(path)
  announce()
}

export const registerSquads = () => {
  ipcMain.handle(ipcChannels.squads.list, (_event, workspaces: unknown) => listSquads(workspaces))

  ipcMain.handle(ipcChannels.squads.save, (_event, path: unknown, squad: unknown) =>
    saveSquad(path, squad),
  )

  ipcMain.handle(ipcChannels.squads.create, (_event, squad: unknown, workspace: unknown) =>
    createSquad(squad, workspace),
  )

  ipcMain.handle(ipcChannels.squads.delete, (_event, path: unknown) => removeSquad(path))

  ipcMain.handle(ipcChannels.squads.open, (_event, path: unknown) => {
    catalog.open(path)
  })
}
