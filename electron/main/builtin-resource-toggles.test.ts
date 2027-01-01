import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { setDataDirForTest } from '../../shared/storage/json-file.js'

const root = mkdtempSync(join(tmpdir(), 'pilot-toggle-root-'))
const data = mkdtempSync(join(tmpdir(), 'pilot-toggle-data-'))
const agentDir = join(root, 'resources', 'builtin', 'agents')
const squadDir = join(root, 'resources', 'builtin', 'squads')

mkdirSync(agentDir, { recursive: true })
mkdirSync(squadDir, { recursive: true })
writeFileSync(
  join(agentDir, 'toggle-demo.md'),
  '---\nid: toggle-demo\nname: Toggle Demo\ndescription: Demo agent\n---\n\nDemo agent.\n',
)
writeFileSync(
  join(squadDir, 'toggle-squad.md'),
  '---\nid: toggle-squad\nname: Toggle Squad\ndescription: Demo squad\n---\n\nDemo squad.\n',
)

process.env.APP_ROOT = root
setDataDirForTest(data)

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: { openPath: async () => '' },
  BrowserWindow: { getAllWindows: () => [] },
}))

const { settingsKeys } = await import('../../shared/settings/settings-keys.js')
const { updateSettings } = await import('../../shared/settings/settings.js')
const { agentFor, agentsForRoots, listAgents } = await import('./agents.js')
const { listSquads, squadFor } = await import('./squads.js')

afterEach(() => {
  updateSettings({ [settingsKeys.agents.toggles]: null, [settingsKeys.squads.toggles]: null })
})

afterAll(() => {
  setDataDirForTest(undefined)
  Reflect.deleteProperty(process.env, 'APP_ROOT')
  rmSync(root, { recursive: true, force: true })
  rmSync(data, { recursive: true, force: true })
})

describe('builtin resource toggles', () => {
  it('hides a disabled builtin agent from active lists and lookups but keeps it listed', async () => {
    expect((await agentsForRoots([])).some((row) => row.id === 'toggle-demo')).toBe(true)

    updateSettings({ [settingsKeys.agents.toggles]: { 'toggle-demo': false } })

    expect((await agentsForRoots([])).some((row) => row.id === 'toggle-demo')).toBe(false)
    expect(await agentFor([], 'toggle-demo')).toBeNull()
    expect(
      (await listAgents([])).some((row) => row.id === 'toggle-demo' && row.source === 'builtin'),
    ).toBe(true)

    updateSettings({ [settingsKeys.agents.toggles]: null })

    expect((await agentsForRoots([])).some((row) => row.id === 'toggle-demo')).toBe(true)
  })

  it('hides a disabled builtin squad from lookups but keeps it listed', async () => {
    expect(await squadFor([], 'toggle-squad')).not.toBeNull()

    updateSettings({ [settingsKeys.squads.toggles]: { 'toggle-squad': false } })

    expect(await squadFor([], 'toggle-squad')).toBeNull()
    expect(
      (await listSquads([])).some((row) => row.id === 'toggle-squad' && row.source === 'builtin'),
    ).toBe(true)

    updateSettings({ [settingsKeys.squads.toggles]: null })

    expect(await squadFor([], 'toggle-squad')).not.toBeNull()
  })
})
