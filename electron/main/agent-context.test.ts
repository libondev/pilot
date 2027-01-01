import type { AgentRow } from '../../shared/agents/profile.js'
import type { ChatSubagentSummary } from '../../shared/chat/chat.js'
import { describe, expect, it } from 'vite-plus/test'
import { buildMentionedAgentsContext } from './agent-context.js'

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

const child = (
  id: string,
  agentId: string,
  title: string,
  updatedAt: string,
  running = false,
): ChatSubagentSummary => ({
  id,
  parentSessionId: 'parent',
  agentId,
  agentName: 'Worker',
  model: { providerId: 'p', modelId: 'm' },
  title,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt,
  runStatus: running ? null : 'done',
  running,
  waiting: null,
  messageCount: 2,
})

const available = [
  agent('explore', 'Explore', 'Search code'),
  agent('worker', 'Worker', 'Edit files <now>'),
]

describe('buildMentionedAgentsContext', () => {
  it('lists available agents with their description and existing subagents', () => {
    const text = buildMentionedAgentsContext({
      refs: [
        { agentId: 'worker', name: 'Worker' },
        { agentId: 'worker', name: 'Worker' },
      ],
      availableAgents: available,
      existingSubagents: [
        child('c1', 'worker', 'Old run', '2026-01-01T00:00:00Z'),
        child('c2', 'worker', 'Running run', '2026-01-01T00:00:00Z', true),
        child('c3', 'worker', 'Newer run', '2026-01-02T00:00:00Z'),
        child('c4', 'worker', 'Oldest run', '2025-12-31T00:00:00Z'),
        child('c5', 'explore', 'Other agent', '2026-01-03T00:00:00Z'),
      ],
      squadRoleByAgentId: new Map([['worker', 'Edit']]),
      delegateAllowed: true,
    })

    expect(text).toContain('Delegate the requested work')
    expect(text.match(/<agent /g)).toHaveLength(1)
    expect(text).toContain('name="Worker"')
    expect(text).toContain('role="Edit"')
    expect(text).toContain('Edit files &lt;now&gt;')
    expect(text).toContain('id="c2"')
    expect(text).toContain('id="c3"')
    expect(text).toContain('id="c1"')
    expect(text).not.toContain('id="c4"')
    expect(text).not.toContain('id="c5"')
    expect(text.indexOf('c2')).toBeLessThan(text.indexOf('c3'))
  })

  it('marks a missing agent and tells the model it is unavailable', () => {
    const text = buildMentionedAgentsContext({
      refs: [{ agentId: 'ghost', name: 'Ghost "One"' }],
      availableAgents: available,
      existingSubagents: [],
      squadRoleByAgentId: new Map(),
      delegateAllowed: true,
    })

    expect(text).toContain('status="missing"')
    expect(text).toContain('name="Ghost &quot;One&quot;"')
    expect(text).toContain('no longer available')
  })

  it('adds the shared workspace guidance when the conversation shares notes and a board', () => {
    const base = {
      refs: [{ agentId: 'explore', name: 'Explore' }],
      availableAgents: available,
      existingSubagents: [],
      squadRoleByAgentId: new Map(),
      delegateAllowed: true,
    }
    const plain = buildMentionedAgentsContext(base)
    const shared = buildMentionedAgentsContext({ ...base, shared: true })

    expect(plain).not.toContain('Shared workspace tools')
    expect(shared).toContain('Shared workspace tools are available')
    expect(shared).toContain('`shared_note`')
    expect(shared).toContain('`shared_board`')
  })

  it('says plainly when delegation is disabled', () => {
    const text = buildMentionedAgentsContext({
      refs: [{ agentId: 'explore', name: 'Explore' }],
      availableAgents: available,
      existingSubagents: [],
      squadRoleByAgentId: new Map(),
      delegateAllowed: false,
    })

    expect(text).toContain('delegation is disabled')
    expect(text).not.toContain('using `delegate`')
    expect(text).toContain('status="available"')
  })

  it('skips the self agent and returns empty for no refs', () => {
    expect(
      buildMentionedAgentsContext({
        refs: [{ agentId: 'worker', name: 'Worker' }],
        availableAgents: available,
        existingSubagents: [],
        squadRoleByAgentId: new Map(),
        delegateAllowed: true,
        selfAgentId: 'worker',
      }),
    ).toBe('')
    expect(
      buildMentionedAgentsContext({
        refs: [],
        availableAgents: available,
        existingSubagents: [],
        squadRoleByAgentId: new Map(),
        delegateAllowed: true,
      }),
    ).toBe('')
  })
})
