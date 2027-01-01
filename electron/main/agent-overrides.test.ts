import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { setDataDirForTest } from '../../shared/storage/json-file.js'

const root = mkdtempSync(join(tmpdir(), 'pilot-agent-override-root-'))
const data = mkdtempSync(join(tmpdir(), 'pilot-agent-override-data-'))
const agentDir = join(root, 'resources', 'builtin', 'agents')
const workspace = join(root, 'workspace')

mkdirSync(agentDir, { recursive: true })
mkdirSync(join(workspace, '.agents', 'agents'), { recursive: true })
writeFileSync(
  join(agentDir, 'override-demo.md'),
  '---\nid: override-demo\nname: Override Demo\ndescription: Demo agent\neffort: low\n---\n\nDemo agent.\n',
)
writeFileSync(
  join(workspace, '.agents', 'agents', 'user-demo.md'),
  '---\nid: user-demo\nname: User Demo\ndescription: User agent\nmodel: provider-a/model-x\n---\n\nUser agent.\n',
)

process.env.APP_ROOT = root
setDataDirForTest(data)

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  shell: { openPath: async () => '' },
  BrowserWindow: { getAllWindows: () => [] },
}))

const { localConnectionId } = await import('../../shared/workspace/connections.js')
const { settingsKeys } = await import('../../shared/settings/settings-keys.js')
const { updateSettings } = await import('../../shared/settings/settings.js')
const { agentFor, agentsForRoots, listAgents } = await import('./agents.js')

const workspaces = [{ id: 'ws', name: 'Workspace', roots: [workspace] }]
const roots = [{ label: 'workspace', path: workspace, connectionId: localConnectionId }]

afterEach(() => {
  updateSettings({ [settingsKeys.agents.overrides]: null })
})

afterAll(() => {
  setDataDirForTest(undefined)
  Reflect.deleteProperty(process.env, 'APP_ROOT')
  rmSync(root, { recursive: true, force: true })
  rmSync(data, { recursive: true, force: true })
})

describe('builtin agent overrides', () => {
  it('replaces model and effort while keeping the builtin definition on the row', async () => {
    const before = (await listAgents([])).find((row) => row.id === 'override-demo')
    expect(before).toMatchObject({ model: null, effort: 'low', source: 'builtin' })
    expect(before?.overridden).toBeUndefined()

    updateSettings({
      [settingsKeys.agents.overrides]: {
        'override-demo': { model: 'provider-a/model-x', effort: '' },
      },
    })

    const expected = {
      model: { providerId: 'provider-a', modelId: 'model-x' },
      effort: null,
      overridden: {
        description: 'Demo agent',
        model: null,
        effort: 'low',
        prompt: 'Demo agent.',
        profile: { tools: {}, skillScope: 'inherit', skillNames: [], instructionScope: 'inherit' },
      },
    }

    expect((await listAgents([])).find((row) => row.id === 'override-demo')).toMatchObject(expected)
    expect((await agentsForRoots([])).find((row) => row.id === 'override-demo')).toMatchObject(
      expected,
    )
    expect(await agentFor([], 'override-demo')).toMatchObject(expected)
  })

  it('overrides description, instructions and profile fields independently', async () => {
    updateSettings({
      [settingsKeys.agents.overrides]: {
        'override-demo': {
          description: 'Edited',
          prompt: 'New prompt.',
          profile: {
            tools: { read: 'always' },
            skillScope: 'isolated',
            skillNames: ['git'],
            instructionScope: 'isolated',
          },
        },
      },
    })

    const row = await agentFor([], 'override-demo')
    expect(row).toMatchObject({
      description: 'Edited',
      model: null,
      effort: 'low',
      prompt: 'New prompt.',
      profile: {
        tools: { read: 'always' },
        skillScope: 'isolated',
        skillNames: ['git'],
        instructionScope: 'isolated',
      },
      overridden: {
        description: 'Demo agent',
        prompt: 'Demo agent.',
        profile: { tools: {}, skillScope: 'inherit', skillNames: [], instructionScope: 'inherit' },
      },
    })
  })

  it('restores the builtin values when the override is removed', async () => {
    updateSettings({
      [settingsKeys.agents.overrides]: {
        'override-demo': { model: 'provider-a/model-x', effort: 'high', description: 'Edited' },
      },
    })

    expect(await agentFor([], 'override-demo')).toMatchObject({
      description: 'Edited',
      effort: 'high',
    })

    updateSettings({ [settingsKeys.agents.overrides]: null })

    const row = await agentFor([], 'override-demo')
    expect(row).toMatchObject({ description: 'Demo agent', model: null, effort: 'low' })
    expect(row?.overridden).toBeUndefined()
  })

  it('leaves user agents untouched even when the override names their id', async () => {
    updateSettings({
      [settingsKeys.agents.overrides]: {
        'user-demo': { model: '', effort: 'high', description: 'Edited' },
      },
    })

    const row = (await agentsForRoots(roots)).find((entry) => entry.id === 'user-demo')
    expect(row).toMatchObject({
      model: { providerId: 'provider-a', modelId: 'model-x' },
      description: 'User agent',
      effort: null,
      source: 'workspace',
    })
    expect(row?.overridden).toBeUndefined()

    const listed = (await listAgents(workspaces)).find((entry) => entry.id === 'user-demo')
    expect(listed).not.toHaveProperty('overridden')
    expect(listed?.effort).toBeNull()
  })

  it('drops unreadable fields without affecting readable ones', async () => {
    updateSettings({
      [settingsKeys.agents.overrides]: {
        'override-demo': { model: 'not-a-model', effort: 'enormous', description: 'Kept' },
      },
    })

    const row = await agentFor([], 'override-demo')
    expect(row).toMatchObject({ description: 'Kept', model: null, effort: 'low' })
    expect(row?.overridden?.description).toBe('Demo agent')
  })
})
