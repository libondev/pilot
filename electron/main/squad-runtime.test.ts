import type { AgentRow } from '../../shared/agents/profile.js'
import { describe, expect, it, vi } from 'vite-plus/test'

const agent = (id: string, name: string, description: string): AgentRow => ({
  id,
  name,
  description,
  model: null,
  effort: null,
  prompt: '',
  profile: { tools: {}, skillScope: 'inherit', skillNames: [], instructionScope: 'inherit' },
  path: `/agents/${id}.md`,
  source: 'builtin',
  workspace: null,
  writable: false,
})

const explore = agent('explore', 'Explore', 'Search')
const worker = agent('worker', 'Worker', 'Edit')
const writer = agent('writer', 'Writer', 'Write docs')

vi.mock('./agents.js', () => ({ agentsForRoots: async () => [explore, worker, writer] }))
vi.mock('./squads.js', () => ({
  squadFor: async (_roots: unknown, id: string) =>
    id === 'dev-team'
      ? {
          id: 'dev-team',
          name: 'Dev Team',
          description: 'Team',
          leaderId: 'lead',
          members: [
            { agentId: 'lead', role: 'Lead' },
            {
              agentId: 'explore',
              role: 'Search',
              model: { providerId: 'openai', modelId: 'gpt-4o-mini' },
              effort: 'low',
            },
            { agentId: 'worker', role: '' },
          ],
          peerCommunication: true,
          maxWakeups: 6,
          prompt: '',
          path: '/squads/dev-team.md',
          source: 'builtin',
          workspace: null,
          writable: false,
        }
      : null,
}))

const { appendRosterAgents, resolveSquadContext, withSharedTools } =
  await import('./squad-runtime.js')

describe('resolveSquadContext', () => {
  it('has no roster without a squad instead of injecting explore', async () => {
    const context = await resolveSquadContext([], null)

    expect(context.squad).toBeNull()
    expect(context.roster).toEqual([])
    expect(context.activeAgents.map((entry) => entry.id)).toEqual(['explore', 'worker', 'writer'])
  })

  it('builds the roster from squad members only', async () => {
    const context = await resolveSquadContext([], 'dev-team')

    expect(context.roster.map((entry) => entry.agent.id)).toEqual(['explore', 'worker'])
    expect(context.roster[0]?.role).toBe('Search')
    expect(context.roster[0]?.model).toEqual({ providerId: 'openai', modelId: 'gpt-4o-mini' })
    expect(context.roster[0]?.effort).toBe('low')
    expect(context.roster[1]?.role).toBe('Edit')
    expect(context.roster[1]?.model).toBeUndefined()
    expect(context.roster[1]?.effort).toBeUndefined()
  })
})

describe('appendRosterAgents', () => {
  it('adds referenced agents once, keeps squad roles, excludes self and unknown ids', () => {
    const roster = [{ agent: explore, role: 'Search' }]
    const added = appendRosterAgents(roster, {
      agentIds: ['explore', 'worker', 'writer', 'ghost', 'writer', 'explore'],
      availableAgents: [explore, worker, writer],
      squadRoleByAgentId: new Map([
        ['worker', 'Edit'],
        ['writer', 'Docs'],
      ]),
      selfAgentId: 'explore',
    })

    expect(roster.map((entry) => [entry.agent.id, entry.role])).toEqual([
      ['explore', 'Search'],
      ['worker', 'Edit'],
      ['writer', 'Docs'],
    ])
    expect(added.map((entry) => entry.id)).toEqual(['worker', 'writer'])

    const plain = [] as { agent: AgentRow; role: string }[]

    appendRosterAgents(plain, {
      agentIds: ['writer'],
      availableAgents: [writer],
      squadRoleByAgentId: new Map(),
    })
    expect(plain[0]?.role).toBe('Write docs')
  })
})

describe('withSharedTools', () => {
  it('ensures delegate and subagent for squad leaders unless delegate is explicitly off', () => {
    const ensured = withSharedTools({ modes: { read: 'always' }, allow: ['read'] }, true, {
      squadLeader: true,
    })

    expect(ensured.modes.shared_note).toBe('always')
    expect(ensured.modes.shared_task).toBe('always')
    expect(ensured.modes.shared_board).toBe('always')
    expect(ensured.modes.todo_list).toBe('off')
    expect(ensured.modes.delegate).toBe('always')
    expect(ensured.modes.subagent).toBe('always')
    expect(ensured.allow).toEqual(
      expect.arrayContaining([
        'read',
        'shared_note',
        'shared_task',
        'shared_board',
        'delegate',
        'subagent',
      ]),
    )

    const disabled = withSharedTools(
      { modes: { read: 'always', delegate: 'off' }, allow: ['read', 'delegate'] },
      true,
      { squadLeader: true },
    )

    expect(disabled.modes.delegate).toBe('off')
    expect(disabled.modes.subagent).toBeUndefined()

    const inheritedOff = withSharedTools(
      { modes: { read: 'always', delegate: 'off' }, allow: ['read', 'delegate'] },
      true,
      { squadLeader: true, delegateExplicitlyOff: false },
    )

    expect(inheritedOff.modes.delegate).toBe('always')
    expect(inheritedOff.modes.subagent).toBe('always')
  })
})
