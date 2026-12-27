import { describe, expect, it } from 'vite-plus/test'
import { fallbackSquadId, isSquadId, parseSquadMembers, squadDelegateMembers } from './squad.js'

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
})
