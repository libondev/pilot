/**
 * A query is a subsequence of the label; a match at a string or word start beats one mid-word, and a run
 * of characters beats scattered ones. `positions` indexes into `text`, for marking what matched.
 */

export type FuzzyMatch = {
  score: number
  positions: number[]
}

const SEPARATORS = new Set(['/', '\\', '-', '_', '.', ' '])

const isUpper = (char: string | undefined) => !!char && char >= 'A' && char <= 'Z'

const isLower = (char: string | undefined) => !!char && char >= 'a' && char <= 'z'

export const fuzzyMatch = (text: string, query: string): FuzzyMatch | null => {
  const needle = query.trim().toLowerCase()

  if (!needle) {
    return { score: 0, positions: [] }
  }

  const haystack = text.toLowerCase()
  const positions: number[] = []
  let score = 0
  let from = 0

  for (const char of needle) {
    const index = haystack.indexOf(char, from)

    if (index < 0) {
      return null
    }

    positions.push(index)
    from = index + 1
    score += 1

    if (positions.length > 1 && index === positions[positions.length - 2] + 1) {
      // One run is the strongest signal that this is the intended label
      score += 5
    }

    if (index === 0) {
      score += 8
    } else if (SEPARATORS.has(haystack[index - 1])) {
      // A word start, which is what `sm` for `src/main` aims at
      score += 6
    } else if (isUpper(text[index]) && isLower(text[index - 1])) {
      // camelCase boundary, read from the original text: lowercasing loses it
      score += 4
    }
  }

  const first = positions[0]
  const last = positions[positions.length - 1]

  // Deep and spread-out matches are worse answers than near and compact ones
  score -= Math.min(first * 0.15, 5)
  score -= Math.min((last - first - (needle.length - 1)) * 0.2, 4)

  return { score: Math.max(score, 1), positions }
}
