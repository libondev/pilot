export const leaderMentionTarget = 'leader'

// Excludes email local-parts before `@` and npm-style `@scope/pkg` tokens after it.
const mentionPattern = /(?<![A-Za-z0-9._%+-])@([A-Za-z0-9_-]+)(?![A-Za-z0-9_-]|\/[A-Za-z0-9._-])/g

export type ParsedBoardMentions = {
  valid: string[]
  ignored: string[]
}

/**
 * Splits deduplicated `@target` mentions into targets valid for the current squad roster and
 * unmatched targets that will be ignored.
 */
export const parseBoardMentions = (
  body: string,
  validTargets: readonly string[],
  excludeTarget?: string | null,
): ParsedBoardMentions => {
  if (!body) {
    return { valid: [], ignored: [] }
  }

  const allowed = new Set(validTargets)
  const seenValid = new Set<string>()
  const seenIgnored = new Set<string>()
  const valid: string[] = []
  const ignored: string[] = []

  mentionPattern.lastIndex = 0
  let match = mentionPattern.exec(body)

  while (match !== null) {
    const target = match[1]

    if (target && target !== excludeTarget) {
      if (allowed.has(target)) {
        if (!seenValid.has(target)) {
          seenValid.add(target)
          valid.push(target)
        }
      } else if (!seenIgnored.has(target)) {
        seenIgnored.add(target)
        ignored.push(target)
      }
    }

    match = mentionPattern.exec(body)
  }

  return { valid, ignored }
}
