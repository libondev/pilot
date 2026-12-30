import type { Squad } from '../../shared/squads/squad.js'
import { describe, expect, it } from 'vite-plus/test'
import { parseSquadDocument, parseSquadInput, serializeSquadDocument } from './squads-file.js'

const sample: Squad = {
  id: 'fullstack',
  name: 'Fullstack Team',
  description: 'Builds and reviews features.',
  leaderId: 'architect',
  members: [
    { agentId: 'explore', role: 'Find code paths' },
    { agentId: 'worker', role: '' },
  ],
  peerCommunication: true,
  maxWakeups: 12,
  prompt: 'Record API contracts in shared_note before editing.',
}

describe('squads-file', () => {
  it('round-trips a squad document and preserves unknown frontmatter keys', () => {
    const text = serializeSquadDocument(sample, { customFlag: true })
    const parsed = parseSquadDocument(text, 'fullstack.md')

    expect(parsed.squad).toEqual(sample)
    expect(parsed.extra).toEqual({ customFlag: true })
  })

  it('round-trips peerCommunication=false and custom maxWakeups', () => {
    const text = serializeSquadDocument({
      ...sample,
      peerCommunication: false,
      maxWakeups: 5,
    })

    expect(text).toContain('peer_communication: false')
    expect(text).toContain('max_wakeups: 5')
    expect(parseSquadDocument(text, 'fullstack.md').squad).toMatchObject({
      peerCommunication: false,
      maxWakeups: 5,
    })
  })

  it('cleans renderer form payloads via parseSquadInput', () => {
    const parsed = parseSquadInput(
      {
        id: 'team-1',
        name: 'Team 1',
        leaderId: '  ',
        members: [
          { agentId: 'explore', role: 'Search' },
          { agentId: 'explore', role: 'Dup' },
        ],
        peerCommunication: false,
        maxWakeups: 999,
        prompt: 'Coordinate clearly.',
      },
      'team.md',
    )

    expect(parsed.id).toBe('team-1')
    expect(parsed.leaderId).toBeNull()
    expect(parsed.members).toEqual([{ agentId: 'explore', role: 'Search' }])
    expect(parsed.peerCommunication).toBe(false)
    expect(parsed.maxWakeups).toBe(50)
  })

  it('round-trips leader and member model/effort overrides', () => {
    const withModels: Squad = {
      ...sample,
      leaderModel: { providerId: 'openai', modelId: 'o3' },
      leaderEffort: 'high',
      members: [
        {
          agentId: 'explore',
          role: 'Find code paths',
          model: { providerId: 'openai', modelId: 'gpt-4o-mini' },
          effort: 'low',
        },
        { agentId: 'worker', role: '' },
      ],
    }
    const text = serializeSquadDocument(withModels)

    expect(text).toContain('leader_model: "openai/o3"')
    expect(text).toContain('leader_effort: "high"')
    expect(text).toContain('model: "openai/gpt-4o-mini"')
    expect(text).toContain('effort: "low"')

    const parsed = parseSquadDocument(text, 'fullstack.md')
    expect(parsed.squad).toEqual(withModels)
  })

  it('round-trips explicit null clears separately from omitted model/effort fields', () => {
    const cleared: Squad = {
      ...sample,
      leaderModel: null,
      leaderEffort: null,
      members: [
        { agentId: 'explore', role: 'Find code paths', model: null, effort: null },
        { agentId: 'worker', role: '' },
      ],
    }
    const text = serializeSquadDocument(cleared)

    expect(text).toContain('leader_model: null')
    expect(text).toContain('leader_effort: null')
    expect(text).toContain('model: null')
    expect(text).toContain('effort: null')

    const parsed = parseSquadDocument(text, 'fullstack.md')
    expect(parsed.squad.leaderModel).toBeNull()
    expect(parsed.squad.leaderEffort).toBeNull()
    expect(parsed.squad.members[0]).toEqual({
      agentId: 'explore',
      role: 'Find code paths',
      model: null,
      effort: null,
    })
    expect('model' in parsed.squad.members[1]!).toBe(false)
    expect('effort' in parsed.squad.members[1]!).toBe(false)
  })
})
