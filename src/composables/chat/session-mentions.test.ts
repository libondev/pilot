import type { AgentRow } from '../../../shared/agents/profile.js'
import type { ChatContainer, ChatSessionSummary } from '../../../shared/chat/chat.js'
import type { SquadRow } from '../../../shared/squads/squad.js'
import { Node, parseHTML } from 'linkedom'
import { describe, expect, it } from 'vite-plus/test'
import {
  fileMentionHtml,
  inspectMentionHtml,
  restorePromptHtml,
  searchMentionAgents,
  searchMentionSessions,
} from './session-mentions.js'

Object.assign(globalThis, {
  Node,
  DOMParser: class {
    parseFromString(html: string) {
      return { body: parseHTML(`<html>${html}</html>`).document.body }
    }
  },
})

it('writes file chips with escaped paths', () => {
  expect(fileMentionHtml(['/src/a&b.ts'])).toBe(
    '<mention key="/src/a&amp;b.ts">/src/a&amp;b.ts</mention>',
  )
})

const idA = '11111111-1111-4111-8111-111111111111'
const idB = '22222222-2222-4222-8222-222222222222'
const idC = '33333333-3333-4333-8333-333333333333'
const idD = '44444444-4444-4444-8444-444444444444'

const containerMap = new Map<string, ChatContainer>([
  [
    'c-local',
    {
      id: 'c-local',
      kind: 'folder',
      name: 'pilot',
      roots: [],
      file: null,
      createdAt: '2026-01-01T00:00:00Z',
      available: true,
    },
  ],
  [
    'c-other',
    {
      id: 'c-other',
      kind: 'folder',
      name: 'docs',
      roots: [],
      file: null,
      createdAt: '2026-01-01T00:00:00Z',
      available: true,
    },
  ],
])

const session = (
  id: string,
  containerId: string,
  title: string,
  archived = false,
): ChatSessionSummary => ({
  id,
  containerId,
  title,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  model: { providerId: 'test', modelId: 'test' },
  archived,
  runStatus: 'done',
  unread: false,
  running: false,
  waiting: null,
})

describe('inspectMentionHtml', () => {
  it('extracts unique session chips and skips self or non-session mentions', () => {
    const html = [
      `<mention key="${idA}" data-kind="session">Auth Plan</mention>`,
      `<mention key="${idB}" data-kind="session">Self</mention>`,
      `<mention key="/src/app.ts" data-kind="file">/src/app.ts</mention>`,
      `<mention key="${idA}" data-kind="session">Auth Plan</mention>`,
    ].join(' ')

    const result = inspectMentionHtml(html, idB)

    expect(result.sessionRefs).toEqual([{ sessionId: idA, title: 'Auth Plan' }])
    expect(result.sessionRefCount).toBe(1)
  })

  it('counts unique session chips beyond the cap so the composer can warn', () => {
    const ids = [1, 2, 3, 4, 5, 6].map((n) => `11111111-1111-4111-8111-00000000000${n}`)
    const html = ids.map((id) => `<mention key="${id}" data-kind="session">S</mention>`).join(' ')
    const result = inspectMentionHtml(html)

    expect(result.sessionRefCount).toBe(6)
    expect(result.sessionRefs).toHaveLength(5)
  })
})

describe('restorePromptHtml', () => {
  it('restores matching @title mentions as chips and prepends missing ones', () => {
    const restored = restorePromptHtml('Check @Auth <Plan> and continue', [
      { sessionId: idA, title: 'Auth <Plan>' },
      { sessionId: idC, title: 'MissingRef' },
    ])

    expect(restored).toContain(`<mention key="${idC}" data-kind="session">MissingRef</mention>`)
    expect(restored).toContain(
      `<mention key="${idA}" data-kind="session">Auth &lt;Plan&gt;</mention>`,
    )
    expect(restored).toContain('Check ')
    expect(restored).toContain(' and continue')
  })
})

describe('searchMentionSessions', () => {
  const list = [
    session(idA, 'c-other', 'Release Notes'),
    session(idB, 'c-local', 'Current Chat'),
    session(idC, 'c-local', 'Archived Research', true),
    session(idD, 'c-local', 'Refactor Plan'),
  ]

  it('excludes current and archived chats on empty query and prioritizes same workspace', () => {
    const result = searchMentionSessions({
      sessions: list,
      containers: containerMap,
      currentSessionId: idB,
      currentContainerId: 'c-local',
      query: '',
      untitled: 'Untitled',
      archivedLabel: 'Archived',
      containerLabel: (container) => container.name,
    })

    expect(result.map((entry) => entry.id)).toEqual([idD, idA])
    expect(result[0]?.description).toBe('pilot')
    expect(result[1]?.description).toBe('docs')
  })

  it('surfaces archived sessions when searching with a query', () => {
    const result = searchMentionSessions({
      sessions: list,
      containers: containerMap,
      currentSessionId: idB,
      currentContainerId: 'c-local',
      query: 'Archived',
      untitled: 'Untitled',
      archivedLabel: 'Archived',
      containerLabel: (container) => container.name,
    })

    expect(result.map((entry) => entry.id)).toEqual([idC])
    expect(result[0]?.description).toBe('pilot · Archived')
  })
})

const agentRow = (
  id: string,
  name: string,
  description = '',
  patch: Partial<AgentRow> = {},
): AgentRow => ({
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
  ...patch,
})

const squadRow = (
  id: string,
  leaderId: string | null,
  members: { agentId: string; role: string }[],
): SquadRow => ({
  id,
  name: 'Dev Team',
  description: '',
  leaderId,
  members,
  peerCommunication: true,
  maxWakeups: 12,
  prompt: '',
  path: `/squads/${id}.md`,
  source: 'builtin',
  workspace: null,
  writable: false,
})

describe('agent references', () => {
  it('extracts unique valid agent chips and counts beyond the cap', () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9']
    const html = [
      ...ids.map((id) => `<mention key="${id}" data-kind="agent">Agent ${id}</mention>`),
      '<mention key="a1" data-kind="agent">Agent a1</mention>',
      `<mention key="${idA}" data-kind="session">Chat</mention>`,
      '<mention key="bad id" data-kind="agent">Bad</mention>',
    ].join(' ')

    const result = inspectMentionHtml(html)

    expect(result.agentRefCount).toBe(9)
    expect(result.agentRefs).toHaveLength(8)
    expect(result.agentRefs[0]).toEqual({ agentId: 'a1', name: 'Agent a1' })
  })

  it('restores mixed session and agent chips with longest labels first', () => {
    const restored = restorePromptHtml(
      'Review @Worker and @Work with @Auth <Plan>',
      [{ sessionId: idA, title: 'Work' }],
      [
        { agentId: 'worker', name: 'Worker' },
        { agentId: 'author', name: 'Auth <Plan>' },
      ],
    )

    expect(restored).toContain('<mention key="worker" data-kind="agent">Worker</mention>')
    expect(restored).toContain(`<mention key="${idA}" data-kind="session">Work</mention>`)
    expect(restored).toContain(
      '<mention key="author" data-kind="agent">Auth &lt;Plan&gt;</mention>',
    )
  })

  it('prepends missing agent chips when the label is absent from the text', () => {
    const restored = restorePromptHtml('plain', [], [{ agentId: 'explore', name: 'Explore' }])

    expect(restored.startsWith('<mention key="explore" data-kind="agent">Explore</mention>')).toBe(
      true,
    )
  })
})

describe('searchMentionAgents', () => {
  const agents = [
    agentRow('explore', 'Explore', 'Search code'),
    agentRow('worker', 'Worker', 'Edit code'),
    agentRow('leader', 'Leader', 'Lead the squad'),
    agentRow('broken', 'Broken', 'Bad file', { error: 'unreadable' }),
    agentRow('hidden', 'Hidden', 'Shadowed', { shadowedBy: '/other/hidden.md' }),
    agentRow('dup', 'Worker', 'Second worker', {
      source: 'workspace',
      workspace: { id: 'w', name: 'repo' },
    }),
  ]
  const squad = squadRow('dev-team', 'leader', [
    { agentId: 'worker', role: 'Implementation' },
    { agentId: 'explore', role: 'Research' },
  ])
  const sourceLabel = (row: AgentRow) =>
    row.source === 'workspace' ? `Workspace ${row.workspace?.name}` : 'Built-in'
  const nameOf = (row: AgentRow) => row.name
  const descriptionOf = (row: AgentRow) => row.description

  it('pins squad members, uses squad roles and hides the leader, errors and shadows', () => {
    const result = searchMentionAgents({
      agents,
      squad,
      currentAgentId: 'leader',
      query: '',
      sourceLabel,
      nameOf,
      descriptionOf,
    })

    expect(result.map((entry) => entry.id)).toEqual(['worker', 'explore', 'dup'])
    expect(result[0]?.description).toBe('Implementation')
    expect(result[1]?.description).toBe('Research')
    expect(result[0]?.label).toBe('Worker · Built-in')
    expect(result[2]?.label).toBe('Worker · Workspace repo')
  })

  it('excludes the current agent in a single-agent conversation and fuzzy matches', () => {
    const result = searchMentionAgents({
      agents,
      squad: null,
      currentAgentId: 'worker',
      query: 'explor',
      sourceLabel,
      nameOf,
      descriptionOf,
    })

    expect(result.map((entry) => entry.id)).toEqual(['explore'])
  })

  it('uses the localized copy for a builtin agent and still matches its file name', () => {
    const result = searchMentionAgents({
      agents,
      squad: null,
      currentAgentId: null,
      query: 'Explor',
      sourceLabel,
      nameOf: (row) => (row.id === 'explore' ? '探索助手' : row.name),
      descriptionOf: (row) => (row.id === 'explore' ? '只读检索代码' : row.description),
    })

    expect(result[0]).toMatchObject({
      id: 'explore',
      label: '探索助手',
      description: '只读检索代码',
    })
  })
})
