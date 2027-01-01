import type { Squad } from './squad.js'
import { describe, expect, it } from 'vite-plus/test'
import {
  applySquadOverride,
  decodeSquadOverride,
  fallbackSquadId,
  isSquadId,
  parseSquadMembers,
  parseStoredSquadOverrides,
  squadDelegateMembers,
  storedSquadOverride,
} from './squad.js'

describe('squad helpers', () => {
  it('validates squad ids', () => {
    expect(isSquadId('fullstack-squad')).toBe(true)
    expect(isSquadId('dev_team_1')).toBe(true)
    expect(isSquadId('')).toBe(false)
    expect(isSquadId('bad id')).toBe(false)
  })

  it('produces deterministic fallback ids from paths', () => {
    const first = fallbackSquadId('/repo/.agents/squads/team.md')
    const second = fallbackSquadId('/repo/.agents/squads/team.md')
    const other = fallbackSquadId('/other/.agents/squads/team.md')

    expect(first).toBe(second)
    expect(first).not.toBe(other)
    expect(isSquadId(first)).toBe(true)
  })

  it('parses string and object members and deduplicates by agent id', () => {
    expect(
      parseSquadMembers([
        'explore',
        { agent: 'worker', role: 'Implement scoped edits' },
        { agentId: 'explore', role: 'Ignored duplicate' },
        { agentId: 'reviewer', role: '  Review diffs  ' },
        { role: 'missing agent' },
        '',
      ]),
    ).toEqual([
      { agentId: 'explore', role: '' },
      { agentId: 'worker', role: 'Implement scoped edits' },
      { agentId: 'reviewer', role: 'Review diffs' },
    ])
  })

  it('leaves the leader out of the delegation roster', () => {
    const members = [
      { agentId: 'leader', role: 'Coordinates' },
      { agentId: 'worker', role: '' },
    ]

    expect(squadDelegateMembers({ leaderId: 'leader', members })).toEqual([
      { agentId: 'worker', role: '' },
    ])
    expect(squadDelegateMembers({ leaderId: null, members })).toEqual(members)
  })

  it('parses optional member model and effort values including explicit null clears', () => {
    expect(
      parseSquadMembers([
        { agent: 'explore', model: 'openai/gpt-4o-mini', effort: 'low' },
        { agent: 'worker', model: { providerId: 'anthropic', modelId: 'claude-3-7-sonnet' } },
        { agent: 'reviewer', model: 'invalid', effort: 'bogus' },
        { agent: 'cleared', model: null, effort: '' },
      ]),
    ).toEqual([
      {
        agentId: 'explore',
        role: '',
        model: { providerId: 'openai', modelId: 'gpt-4o-mini' },
        effort: 'low',
      },
      {
        agentId: 'worker',
        role: '',
        model: { providerId: 'anthropic', modelId: 'claude-3-7-sonnet' },
      },
      { agentId: 'reviewer', role: '' },
      { agentId: 'cleared', role: '', model: null, effort: null },
    ])
  })

  it('round-trips and applies stored squad model overrides', () => {
    const stored = storedSquadOverride({
      leaderModel: { providerId: 'openai', modelId: 'o3' },
      leaderEffort: 'high',
      members: {
        explore: { model: { providerId: 'openai', modelId: 'gpt-4o-mini' }, effort: 'low' },
        worker: { effort: null },
      },
    })

    expect(stored).toEqual({
      leaderModel: 'openai/o3',
      leaderEffort: 'high',
      members: {
        explore: { model: 'openai/gpt-4o-mini', effort: 'low' },
        worker: { effort: '' },
      },
    })

    const parsed = parseStoredSquadOverrides({
      'dev-team': stored,
      'bad id': { leaderModel: 'openai/o3' },
      empty: { leaderModel: 'invalid', leaderEffort: 'nope' },
    })

    expect(Object.keys(parsed)).toEqual(['dev-team'])

    const decoded = decodeSquadOverride(parsed['dev-team']!)
    const base: Squad = {
      id: 'dev-team',
      name: 'Dev Team',
      description: '',
      leaderId: 'coordinator',
      members: [
        { agentId: 'explore', role: 'Search' },
        { agentId: 'worker', role: 'Edit', effort: 'high' },
      ],
      peerCommunication: true,
      maxWakeups: 12,
      prompt: '',
    }
    const applied = applySquadOverride(base, decoded)

    expect(applied.leaderModel).toEqual({ providerId: 'openai', modelId: 'o3' })
    expect(applied.leaderEffort).toBe('high')
    expect(applied.members[0]).toEqual({
      agentId: 'explore',
      role: 'Search',
      model: { providerId: 'openai', modelId: 'gpt-4o-mini' },
      effort: 'low',
    })
    expect(applied.members[1]).toEqual({
      agentId: 'worker',
      role: 'Edit',
      effort: null,
    })
  })
})
