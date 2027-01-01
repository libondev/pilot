import { describe, expect, it } from 'vite-plus/test'
import {
  buildMemberHandles,
  leaderMentionTarget,
  multiInstanceHandles,
  parseBoardMentions,
  parseInstanceMention,
} from './mentions.js'

const roster = ['explore', 'worker', 'reviewer', leaderMentionTarget]

const validMentions = (
  body: string,
  validTargets: readonly string[],
  excludeTarget?: string | readonly string[],
) => parseBoardMentions(body, validTargets, excludeTarget).valid

describe('parseBoardMentions', () => {
  it('extracts valid mentions at start, whitespace, and English/Chinese punctuation boundaries', () => {
    expect(
      validMentions('@explore check this, then ask @worker。（也可以通知@reviewer）', roster),
    ).toEqual(['explore', 'worker', 'reviewer'])
  })

  it('ignores email addresses and unknown agent ids', () => {
    expect(validMentions('Send mail to user@worker.com or ask @unknown about it.', roster)).toEqual(
      [],
    )
  })

  it('deduplicates mentions and excludes self', () => {
    expect(
      validMentions('@worker please check with @explore and @worker.', roster, 'worker'),
    ).toEqual(['explore'])
    expect(
      validMentions(
        '@worker#1 ping @worker#2 and @worker#1.',
        ['worker#1', 'worker#2', 'explore'],
        ['worker#1'],
      ),
    ).toEqual(['worker#2'])
  })

  it('recognizes @leader and excludes it when the leader is the author', () => {
    expect(validMentions('Blocked on schema, @leader please decide.', roster, 'worker')).toEqual([
      'leader',
    ])
    expect(validMentions('Note to @leader and @worker.', roster, 'leader')).toEqual(['worker'])
  })

  it('supports @agent#n instance handles and rejects invalid #0 or non-numeric suffixes', () => {
    expect(
      parseBoardMentions(
        '@worker#1 check API。（请 @worker#2 同步改 UI）ignore @worker#0 and @worker#abc.',
        ['worker', 'worker#1', 'worker#2'],
      ),
    ).toEqual({
      valid: ['worker#1', 'worker#2'],
      ignored: [],
    })
  })

  it('reports unknown mentions while ignoring npm scoped packages and handles empty rosters', () => {
    expect(
      parseBoardMentions(
        'Check @vue/reactivity with @explore and @ghost, then tell @ghost again.',
        roster,
      ),
    ).toEqual({
      valid: ['explore'],
      ignored: ['ghost'],
    })

    expect(parseBoardMentions('Ping @explore and @worker.', [])).toEqual({
      valid: [],
      ignored: ['explore', 'worker'],
    })
  })
})

describe('instance handles', () => {
  it('parses instance mentions and orders handles deterministically by createdAt then id', () => {
    expect(parseInstanceMention('worker')).toEqual({ agentId: 'worker', ordinal: null })
    expect(parseInstanceMention('worker#2')).toEqual({ agentId: 'worker', ordinal: 2 })

    const children = [
      { id: 'c-b', agentId: 'worker', createdAt: '2026-01-01T00:00:02.000Z' },
      { id: 'c-a', agentId: 'worker', createdAt: '2026-01-01T00:00:02.000Z' },
      { id: 'c-explore', agentId: 'explore', createdAt: '2026-01-01T00:00:01.000Z' },
    ]
    const index = buildMemberHandles(children)

    expect(index.handlesByAgentId.get('worker')).toEqual(['worker#1', 'worker#2'])
    expect(index.byHandle.get('worker#1')).toBe('c-a')
    expect(index.byHandle.get('worker#2')).toBe('c-b')
    expect(index.bySessionId.get('c-explore')).toBe('explore#1')

    const multi = multiInstanceHandles(children)
    expect(multi.size).toBe(2)
    expect(multi.get('c-a')).toBe('worker#1')
    expect(multi.get('c-b')).toBe('worker#2')
    expect(multi.has('c-explore')).toBe(false)
  })
})
