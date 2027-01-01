export const leaderMentionTarget = 'leader'

// Excludes email local-parts before `@`, npm-style `@scope/pkg`, and invalid `#0` / `#abc` suffixes.
const mentionPattern =
  /(?<![A-Za-z0-9._%+-])@([A-Za-z0-9_-]+(?:#[1-9]\d*)?)(?![A-Za-z0-9_#-]|\/[A-Za-z0-9._-])/g

type ParsedBoardMentions = {
  valid: string[]
  ignored: string[]
}

export type InstanceMention = {
  agentId: string
  ordinal: number | null
}

type HandleMember = {
  id: string
  agentId: string | null
  createdAt: string
}

export type MemberHandleIndex = {
  bySessionId: Map<string, string>
  byHandle: Map<string, string>
  handlesByAgentId: Map<string, string[]>
}

export const parseInstanceMention = (target: string): InstanceMention => {
  const hash = target.indexOf('#')

  if (hash === -1) {
    return { agentId: target, ordinal: null }
  }

  const raw = target.slice(hash + 1)
  const ordinal = /^[1-9]\d*$/.test(raw) ? Number(raw) : null

  return { agentId: target.slice(0, hash), ordinal }
}

/** Assigns deterministic 1-based `<agent-id>#<n>` handles ordered by `(createdAt, id)`. */
export const buildMemberHandles = (children: readonly HandleMember[]): MemberHandleIndex => {
  const grouped = new Map<string, HandleMember[]>()

  for (const child of children) {
    if (!child.agentId) {
      continue
    }

    let list = grouped.get(child.agentId)

    if (!list) {
      list = []
      grouped.set(child.agentId, list)
    }

    list.push(child)
  }

  const bySessionId = new Map<string, string>()
  const byHandle = new Map<string, string>()
  const handlesByAgentId = new Map<string, string[]>()

  for (const [agentId, list] of grouped) {
    list.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    )

    const handles: string[] = []

    for (const [index, child] of list.entries()) {
      const handle = `${agentId}#${index + 1}`
      bySessionId.set(child.id, handle)
      byHandle.set(handle, child.id)
      handles.push(handle)
    }

    handlesByAgentId.set(agentId, handles)
  }

  return { bySessionId, byHandle, handlesByAgentId }
}

/** Returns `sessionId -> handle` only for roles that have two or more instances. */
export const multiInstanceHandles = (children: readonly HandleMember[]): Map<string, string> => {
  const index = buildMemberHandles(children)
  const multi = new Map<string, string>()

  for (const [sessionId, handle] of index.bySessionId) {
    const { agentId } = parseInstanceMention(handle)

    if ((index.handlesByAgentId.get(agentId)?.length ?? 0) > 1) {
      multi.set(sessionId, handle)
    }
  }

  return multi
}

/**
 * Splits deduplicated `@target` mentions into targets valid for the current squad roster and
 * unmatched targets that will be ignored.
 */
export const parseBoardMentions = (
  body: string,
  validTargets: readonly string[],
  excludeTarget?: string | readonly string[] | null,
): ParsedBoardMentions => {
  if (!body) {
    return { valid: [], ignored: [] }
  }

  const allowed = new Set(validTargets)
  let excluded: Set<string>

  if (typeof excludeTarget === 'string') {
    excluded = new Set([excludeTarget])
  } else if (Array.isArray(excludeTarget)) {
    excluded = new Set(excludeTarget)
  } else {
    excluded = new Set()
  }

  const seenValid = new Set<string>()
  const seenIgnored = new Set<string>()
  const valid: string[] = []
  const ignored: string[] = []

  mentionPattern.lastIndex = 0
  let match = mentionPattern.exec(body)

  while (match !== null) {
    const target = match[1]

    if (target && !excluded.has(target)) {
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
