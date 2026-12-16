import { describe, expect, it } from 'vite-plus/test'
import { bestFuzzyScore, fuzzyMatch } from './fuzzy.js'

describe('fuzzyMatch', () => {
  it('prefers the contiguous run over scattered characters in a path', () => {
    const identity = fuzzyMatch('resources/builtin/system-prompt/identity.md', 'identi')
    const credentials = fuzzyMatch('shared/credentials/credentials.ts', 'identi')

    expect(identity?.positions).toEqual([32, 33, 34, 35, 36, 37])
    expect(identity!.score).toBeGreaterThan(credentials!.score)
  })

  it('reports positions in the original text, sorted ascending', () => {
    expect(fuzzyMatch('CredentialStore', 'cs')?.positions).toEqual([0, 10])
    expect(fuzzyMatch('readme.md', 'README')?.positions).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('prefers a word start over a mid-word hit', () => {
    expect(fuzzyMatch('src/main', 'sm')?.positions).toEqual([0, 4])
  })

  it('returns null when the query is not a subsequence', () => {
    expect(fuzzyMatch('src/main', 'zz')).toBeNull()
  })

  it('treats an empty query as a zero-score match with no positions', () => {
    expect(fuzzyMatch('src/main', '   ')).toEqual({ score: 0, positions: [] })
  })
})

describe('bestFuzzyScore', () => {
  it('keeps the highest score across the fields', () => {
    const fields = ['credential store', 'Credentials']

    expect(bestFuzzyScore('cred', fields)).toBe(fuzzyMatch('Credentials', 'cred')!.score)
  })

  it('is zero when no field matches', () => {
    expect(bestFuzzyScore('zz', ['credentials', 'store'])).toBe(0)
  })
})
