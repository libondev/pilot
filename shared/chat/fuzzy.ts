/**
 * The matching behind the input box's lists: a query is a subsequence of the label, and where it
 * lands decides the score — the start of the string or of a word beats the middle of a word, and
 * characters typed in one run beat characters scattered across the label.
 *
 * `positions` comes back so the renderer can mark what matched; it indexes into `text`.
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
      // Typed in one run: the strongest signal that this is the intended label
      score += 5
    }

    if (index === 0) {
      score += 8
    } else if (SEPARATORS.has(haystack[index - 1])) {
      // A word start, which is what someone typing `sm` for `src/main` is aiming at
      score += 6
    } else if (isUpper(text[index]) && isLower(text[index - 1])) {
      // camelCase boundary, read from the original text: lowercasing loses it
      score += 4
    }
  }

  const first = positions[0]
  const last = positions[positions.length - 1]

  // A match buried deep in a long path is a worse answer than one near the front, and one spread
  // across the whole path is worse than a compact run
  score -= Math.min(first * 0.15, 5)
  score -= Math.min((last - first - (needle.length - 1)) * 0.2, 4)

  return { score: Math.max(score, 1), positions }
}
