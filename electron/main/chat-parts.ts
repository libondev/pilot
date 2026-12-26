import type {
  ChatNestedCall,
  ChatPart,
  ChatPicture,
  ChatSource,
  ChatToolEnvironment,
  ChatToolPart,
} from '../../shared/chat/chat.js'
import type { ToolCall } from '@earendil-works/pi-ai'

/**
 * The parts a reply is made of: every function returns the next list instead of changing one, and the
 * run keeps every side effect, which is what lets a recorded run be replayed.
 */

/** Our own parts are `p0`, `p1`… within one reply; a tool part keeps the provider's call id. */
const nextPartId = (parts: readonly ChatPart[]) => {
  let next = 0

  for (const part of parts) {
    const match = /^p(\d+)$/.exec(part.id)

    if (match) {
      next = Math.max(next, Number(match[1]) + 1)
    }
  }

  return `p${next}`
}

export type Folded = {
  parts: ChatPart[]
  /** Only its chunk has to be sent on. */
  grown?: ChatPart
  /** Has to be sent whole. */
  added?: ChatPart
}

const unchanged = (parts: readonly ChatPart[]): Folded => ({ parts: [...parts] })

/**
 * Text extends the part the reply ends with when that part is text: an answer carries on across a
 * second round, and across a continue that appended to the reply it was asked to extend.
 *
 * What the model is sent is the row's transcript, so a round boundary is nothing this fold has to
 * preserve.
 */
const replaceTail = (parts: readonly ChatPart[], grown: ChatPart): ChatPart[] => {
  const next = parts.slice()
  next[next.length - 1] = grown

  return next
}

export const withTextDelta = (parts: readonly ChatPart[], text: string): Folded => {
  const last = parts.at(-1)

  if (last?.type === 'text') {
    const grown: ChatPart = { ...last, text: last.text + text }

    return { parts: replaceTail(parts, grown), grown }
  }

  const added: ChatPart = { id: nextPartId(parts), type: 'text', text }

  return { parts: [...parts, added], added }
}

/** Thinking opens on its first non-blank delta so encrypted/signature-only blocks leave no empty row. */
export const withThinkingDelta = (parts: readonly ChatPart[], delta: string): Folded => {
  if (!delta) {
    return unchanged(parts)
  }

  const last = parts.at(-1)

  if (last?.type === 'thinking' && last.durationMs === undefined) {
    const grown: ChatPart = { ...last, text: last.text + delta }

    return { parts: replaceTail(parts, grown), grown }
  }

  if (!delta.trim()) {
    return unchanged(parts)
  }

  const added: ChatPart = { id: nextPartId(parts), type: 'thinking', text: delta }

  return { parts: [...parts, added], added }
}

type ThinkingEnd = {
  /** The adapter's final text, which is authoritative over the deltas that built it. */
  text: string
  /** First thinking token to last; the clock lives in the run, not here. */
  durationMs: number
  redacted?: boolean
}

const thinkingEndText = (end: ThinkingEnd, fallback: string) => {
  if (end.redacted) {
    return ''
  }

  return end.text.trim() ? end.text : fallback
}

export const withThinkingEnd = (parts: readonly ChatPart[], end: ThinkingEnd): Folded => {
  const last = parts.at(-1)

  if (last?.type === 'thinking' && last.durationMs === undefined) {
    const grown: ChatPart = {
      ...last,
      text: thinkingEndText(end, last.text),
      durationMs: end.durationMs,
      ...(end.redacted ? { redacted: true } : {}),
    }

    return { parts: replaceTail(parts, grown), grown }
  }

  if (!end.redacted && !end.text.trim()) {
    return unchanged(parts)
  }

  const added: ChatPart = {
    id: nextPartId(parts),
    type: 'thinking',
    // Redacted blocks render localized copy in the UI instead of the adapter's placeholder text.
    text: end.redacted ? '' : end.text,
    durationMs: end.durationMs,
    ...(end.redacted ? { redacted: true } : {}),
  }

  return { parts: [...parts, added], added }
}

export const withThinkingDuration = (parts: readonly ChatPart[], durationMs: number): Folded => {
  const last = parts.at(-1)

  if (last?.type !== 'thinking' || last.durationMs !== undefined) {
    return unchanged(parts)
  }

  const grown: ChatPart = { ...last, durationMs }

  return { parts: replaceTail(parts, grown), grown }
}

/** A call the model made; its id is the provider's, which a replayed transcript must name. */
export const withToolCall = (
  parts: readonly ChatPart[],
  call: ToolCall,
  environment?: ChatToolEnvironment,
): Folded => {
  const added: ChatPart = {
    id: call.id,
    type: 'tool',
    name: call.name,
    input: JSON.stringify(call.arguments, null, 2),
    ...(environment ? { environment } : {}),
  }

  return { parts: [...parts, added], added }
}

type ToolOutcome = {
  output: string
  isError?: boolean
  durationMs?: number
  /** Drawn as cards beside the call. */
  sources?: readonly ChatSource[]
  /** Replayed as blocks on the tool result. */
  images?: readonly ChatPicture[]
}

export const withToolOutput = (
  parts: readonly ChatPart[],
  toolCallId: string,
  outcome: ToolOutcome,
): Folded => {
  const index = parts.findIndex((part) => part.type === 'tool' && part.id === toolCallId)
  const part = parts[index]

  if (part?.type !== 'tool') {
    return unchanged(parts)
  }

  const grown: ChatToolPart = {
    ...part,
    output: outcome.output,
    ...(outcome.isError ? { isError: true } : {}),
    ...(typeof outcome.durationMs === 'number' ? { durationMs: outcome.durationMs } : {}),
    ...(outcome.sources?.length ? { sources: [...outcome.sources] } : {}),
    ...(outcome.images?.length ? { images: [...outcome.images] } : {}),
  }

  return { parts: parts.map((entry, at) => (at === index ? grown : entry)), grown }
}

/** Links a tool part to its persisted child subagent session without altering transcript bytes. */
export const withToolChildSession = (
  parts: readonly ChatPart[],
  toolCallId: string,
  childSessionId: string,
): Folded => {
  const index = parts.findIndex((part) => part.type === 'tool' && part.id === toolCallId)
  const part = parts[index]

  if (part?.type !== 'tool') {
    return unchanged(parts)
  }

  const grown: ChatToolPart = { ...part, childSessionId }

  return { parts: parts.map((entry, at) => (at === index ? grown : entry)), grown }
}

/**
 * Display only, like a source card, so the parent's own output and timing stay as they are; the call
 * is matched by id so a later update replaces the line instead of appending a second one.
 */
export const withNestedCall = (
  parts: readonly ChatPart[],
  parentId: string,
  call: ChatNestedCall,
): Folded => {
  const index = parts.findIndex((part) => part.type === 'tool' && part.id === parentId)
  const part = parts[index]

  if (part?.type !== 'tool') {
    return unchanged(parts)
  }

  const calls = part.calls ?? []
  const at = calls.findIndex((entry) => entry.id === call.id)
  const next = [...calls]

  if (at < 0) {
    next.push(call)
  } else {
    next[at] = call
  }

  const grown: ChatToolPart = { ...part, calls: next }

  return { parts: parts.map((entry, i) => (i === index ? grown : entry)), grown }
}

const unclosedToolOutput = '[aborted before the tool returned a result]'

/**
 * The card would spin forever and a replay has no result to pair with the call. A call inside a
 * script is closed the same way: its parent's card would otherwise say "running" for a run that is gone.
 */
export const withOpenToolsClosed = (parts: readonly ChatPart[]) => {
  const closed: ChatToolPart[] = []
  const next = parts.map((part) => {
    if (part.type !== 'tool') {
      return part
    }

    const stale = part.calls?.some((call) => call.status === 'running') === true
    const calls = stale
      ? part.calls?.map((call) =>
          call.status === 'running' ? { ...call, status: 'cancelled' as const } : call,
        )
      : part.calls
    const open = part.output === undefined

    if (!open && !stale) {
      return part
    }

    const grown: ChatToolPart = {
      ...part,
      ...(open ? { output: unclosedToolOutput, isError: true } : {}),
      ...(calls ? { calls } : {}),
    }

    closed.push(grown)

    return grown
  })

  return { parts: next, closed }
}

export const withNewPart = (
  parts: readonly ChatPart[],
  build: (id: string) => ChatPart,
): Folded => {
  const added = build(nextPartId(parts))

  return { parts: [...parts, added], added }
}

/** A part that carries its own id: a generated picture names itself with a uuid. */
export const withPart = (parts: readonly ChatPart[], part: ChatPart): Folded => ({
  parts: [...parts, part],
  added: part,
})
