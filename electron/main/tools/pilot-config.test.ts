import type { ToolHost } from './types.js'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vite-plus/test'
import { closeChatDatabase } from '../../../shared/chat/chat-db.js'
import { setDataDirForTest } from '../../../shared/storage/json-file.js'

const h = vi.hoisted(() => ({ home: '' }))

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  app: { getPath: () => h.home, getName: () => 'pilot', getAppPath: () => h.home },
  BrowserWindow: { getAllWindows: () => [] },
  shell: {
    trashItem: async (path: string) => rmSync(path, { force: true }),
    openPath: async () => '',
  },
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()

  return { ...actual, homedir: () => h.home }
})

const home = mkdtempSync(join(tmpdir(), 'pilot-config-tool-'))
h.home = home
setDataDirForTest(home)

const { parseAgentDocument } = await import('../agents-file.js')
const { parseSquadDocument } = await import('../squads-file.js')
const { pilotConfigModule } = await import('./pilot-config.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const tool = pilotConfigModule.create({} as ToolHost)

const textOf = async (args: Record<string, unknown>) => {
  const result = await tool.execute('call', args, undefined)
  const content = (result?.content ?? []) as { type: string; text?: string }[]

  return content
    .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
    .join('\n')
}

const fileIn = (kind: 'agents' | 'squads', prefix: string) => {
  const dir = join(home, '.agents', kind)
  const name = readdirSync(dir).find((entry) => entry.startsWith(prefix))

  expect(name).toBeDefined()

  return join(dir, name!)
}

describe('pilot_config agents', () => {
  it('creates, updates, lists and deletes a global agent', async () => {
    const created = await textOf({
      action: 'agent.save',
      id: 'reviewer',
      agent: {
        name: 'Reviewer',
        description: 'Reviews code changes.',
        prompt: 'Check every diff for regressions.',
        model: 'openai/gpt-5',
        effort: 'high',
        tools: { read: 'always', edit: 'off' },
        skills: { scope: 'isolated', names: ['customizations'] },
        instructions: { scope: 'isolated' },
      },
    })

    expect(created).toContain('Created agent "reviewer"')

    const file = fileIn('agents', 'reviewer-')
    const first = parseAgentDocument(readFileSync(file, 'utf8'), file).agent

    expect(first).toMatchObject({
      id: 'reviewer',
      name: 'Reviewer',
      description: 'Reviews code changes.',
      prompt: 'Check every diff for regressions.',
      model: { providerId: 'openai', modelId: 'gpt-5' },
      effort: 'high',
    })
    expect(first.profile).toEqual({
      tools: { read: 'always', edit: 'off' },
      skillScope: 'isolated',
      skillNames: ['customizations'],
      instructionScope: 'isolated',
    })

    const listed = await textOf({ action: 'agent.list' })

    expect(listed).toContain('"id": "reviewer"')
    expect(listed).toContain('openai/gpt-5')

    const updated = await textOf({
      action: 'agent.save',
      id: 'reviewer',
      agent: { description: 'Reviews diffs only.' },
    })

    expect(updated).toContain('Updated agent "reviewer"')

    const second = parseAgentDocument(readFileSync(file, 'utf8'), file).agent

    expect(second.description).toBe('Reviews diffs only.')
    expect(second.prompt).toBe('Check every diff for regressions.')
    expect(second.model).toEqual({ providerId: 'openai', modelId: 'gpt-5' })
    expect(second.profile.tools).toEqual({ read: 'always', edit: 'off' })

    const deleted = await textOf({ action: 'agent.delete', id: 'reviewer' })

    expect(deleted).toContain('Deleted agent "reviewer"')
    expect(existsSync(file)).toBe(false)
    const afterDelete = JSON.parse(await textOf({ action: 'agent.list' })) as {
      id: string
      source: string
    }[]
    expect(afterDelete.some((entry) => entry.id === 'reviewer' && entry.source === 'global')).toBe(
      false,
    )
  })

  it('reports a missing id and an invalid model', async () => {
    await expect(textOf({ action: 'agent.save', agent: { name: 'No id' } })).rejects.toThrow(
      'agent.save needs id',
    )
    await expect(
      textOf({ action: 'agent.save', id: 'bad', agent: { name: 'Bad', model: 'no-slash' } }),
    ).rejects.toThrow('providerId/modelId')
  })
})

describe('pilot_config squads', () => {
  it('creates, updates, lists and deletes a global squad', async () => {
    const created = await textOf({
      action: 'squad.save',
      id: 'review-crew',
      squad: {
        name: 'Review Crew',
        description: 'Reviews pull requests.',
        prompt: 'Coordinate the review before editing.',
        leaderId: 'reviewer',
        members: [{ agent: 'explore', role: 'Search code' }, 'worker'],
        peerCommunication: false,
        maxWakeups: 5,
      },
    })

    expect(created).toContain('Created squad "review-crew"')

    const file = fileIn('squads', 'review-crew-')
    const first = parseSquadDocument(readFileSync(file, 'utf8'), file).squad

    expect(first).toEqual({
      id: 'review-crew',
      name: 'Review Crew',
      description: 'Reviews pull requests.',
      leaderId: 'reviewer',
      members: [
        { agentId: 'explore', role: 'Search code' },
        { agentId: 'worker', role: '' },
      ],
      peerCommunication: false,
      maxWakeups: 5,
      prompt: 'Coordinate the review before editing.',
    })

    const listed = await textOf({ action: 'squad.list' })

    expect(listed).toContain('"id": "review-crew"')
    expect(listed).toContain('"leaderId": "reviewer"')

    const updated = await textOf({
      action: 'squad.save',
      id: 'review-crew',
      squad: { maxWakeups: 8 },
    })

    expect(updated).toContain('Updated squad "review-crew"')

    const second = parseSquadDocument(readFileSync(file, 'utf8'), file).squad

    expect(second.maxWakeups).toBe(8)
    expect(second.members).toEqual(first.members)
    expect(second.peerCommunication).toBe(false)
    expect(second.prompt).toBe('Coordinate the review before editing.')

    const deleted = await textOf({ action: 'squad.delete', id: 'review-crew' })

    expect(deleted).toContain('Deleted squad "review-crew"')
    expect(existsSync(file)).toBe(false)
  })

  it('reports a missing id', async () => {
    await expect(textOf({ action: 'squad.delete', id: 'nope' })).resolves.toContain(
      'There is no global squad called "nope"',
    )
  })

  it('lists workspace agents and squads when host roots are provided', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'pilot-config-ws-'))

    try {
      mkdirSync(join(ws, '.agents', 'agents'), { recursive: true })
      mkdirSync(join(ws, '.agents', 'squads'), { recursive: true })
      writeFileSync(
        join(ws, '.agents', 'agents', 'ws-helper.md'),
        '---\nid: ws-helper\nname: WS Helper\n---\n\nWorkspace agent.\n',
      )
      writeFileSync(
        join(ws, '.agents', 'squads', 'ws-squad.md'),
        '---\nid: ws-squad\nname: WS Squad\n---\n\nWorkspace squad.\n',
      )

      const wsTool = pilotConfigModule.create({
        roots: [{ label: 'ws', path: ws, connectionId: 'local' }],
      } as unknown as ToolHost)

      const readText = async (args: Record<string, unknown>) => {
        const result = await wsTool.execute('call', args, undefined)
        const content = (result?.content ?? []) as { type: string; text?: string }[]

        return content
          .flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
          .join('\n')
      }

      expect(await readText({ action: 'agent.list' })).toContain('"id": "ws-helper"')
      expect(await readText({ action: 'squad.list' })).toContain('"id": "ws-squad"')
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  })
})
