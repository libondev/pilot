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

type FuzzyIndexHit<T> = {
  item: T
  score: number
}

/** Builds a reusable index so repeated searches over a large list avoid per-item `Fzf` setup. */
export const createFuzzyIndex = <T>(
  items: readonly T[],
  selector: (item: T) => string,
): ((query: string) => FuzzyIndexHit<T>[]) => {
  // fzf's conditional tuple type cannot resolve against an unconstrained generic `T`.
  const fzf = new Fzf(items as readonly unknown[], {
    ...options,
    selector: selector as (item: unknown) => string,
    sort: false,
  })

  return (query: string) => {
    const needle = query.trim()

    if (!needle) {
      return []
    }

    return fzf.find(needle).map((result) => ({
      item: result.item as T,
      score: Math.max(result.score, 1),
    }))
  }
}

/** Best score among `fields`, or 0 when the query matches none of them. */
export const bestFuzzyScore = (query: string, fields: readonly string[]): number => {
  const needle = query.trim()

  if (!needle || !fields.length) {
    return 0
  }

  let best = 0

  for (const result of new Fzf(fields, { ...options, sort: false }).find(needle)) {
    const score = Math.max(result.score, 1)

    if (score > best) {
      best = score
    }
  }

  return best
}
