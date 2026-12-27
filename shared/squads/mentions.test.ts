import { describe, expect, it } from 'vite-plus/test'
import { leaderMentionTarget, parseBoardMentions } from './mentions.js'

const roster = ['explore', 'worker', 'reviewer', leaderMentionTarget]

const validMentions = (body: string, validTargets: readonly string[], excludeTarget?: string) =>
  parseBoardMentions(body, validTargets, excludeTarget).valid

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
  })

  it('recognizes @leader and excludes it when the leader is the author', () => {
    expect(validMentions('Blocked on schema, @leader please decide.', roster, 'worker')).toEqual([
      'leader',
    ])
    expect(validMentions('Note to @leader and @worker.', roster, 'leader')).toEqual(['worker'])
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
