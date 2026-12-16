import { Fzf } from 'fzf'

/**
 * Ranks `text` against `query` with fzf's v2 algorithm. `positions` indexes into `text` as UTF-16 code
 * units; a match never scores below 1, so callers can tell a hit from a miss by score alone.
 */

type FuzzyMatch = {
  score: number
  positions: number[]
}

// Diacritic folding would change string length, so positions would no longer point into `text`
const options = { casing: 'case-insensitive', normalize: false } as const

export const fuzzyMatch = (text: string, query: string): FuzzyMatch | null => {
  const needle = query.trim()

  if (!needle) {
    return { score: 0, positions: [] }
  }

  const [result] = new Fzf([text], options).find(needle)

  if (!result) {
    return null
  }

  return {
    score: Math.max(result.score, 1),
    positions: Array.from(result.positions).sort((left, right) => left - right),
  }
}

/** Best score among `fields`, or 0 when the query matches none of them. */
export const bestFuzzyScore = (query: string, fields: readonly string[]): number => {
  let best = 0

  for (const field of fields) {
    const match = fuzzyMatch(field, query)

    if (match && match.score > best) {
      best = match.score
    }
  }

  return best
}
