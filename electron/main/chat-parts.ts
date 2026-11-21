import type {
  ChatNestedCall,
  ChatPart,
  ChatPicture,
  ChatSource,
  ChatToolPart,
} from '../../shared/chat/chat.js'
import type { ToolCall } from '@earendil-works/pi-ai'

/**
 * The parts a reply is made of, folded one stream event at a time.
 *
 * Every function here returns the next list instead of changing one. The run keeps every side
 * effect — sending a part to the window, snapshotting it, executing the call it describes — so this
 * file is only a description of what an event does to a reply. That is what lets a recorded run be
 * replayed and a reply be built in a test without a provider.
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

/** What one event did to the list. */
export type Folded = {
  parts: ChatPart[]
  /** A part the event grew, so only its chunk has to be sent on. */
  grown?: ChatPart
  /** A part the event added, which has to be sent whole. */
  added?: ChatPart
}

const unchanged = (parts: readonly ChatPart[]): Folded => ({ parts: [...parts] })

/**
 * Text extends the part the reply ends with when that part is text, and starts one otherwise: an
 * answer carries on across a second round of the same turn, and across a continue that appended to
 * the reply it was asked to extend.
 *
 * The parts describe the reply for the reader. What the model is sent is the row's transcript, so a
 * round boundary is nothing this fold has to preserve.
 */
export const withTextDelta = (parts: readonly ChatPart[], text: string): Folded => {
  const last = parts.at(-1)

  if (last?.type === 'text') {
    const grown: ChatPart = { ...last, text: last.text + text }

    return { parts: [...parts.slice(0, -1), grown], grown }
  }

  const added: ChatPart = { id: nextPartId(parts), type: 'text', text }

  return { parts: [...parts, added], added }
}

/** Thinking arrives as one block: a start, its deltas, then an end with the final text. */
export const withThinkingStart = (parts: readonly ChatPart[]): Folded => {
  const added: ChatPart = { id: nextPartId(parts), type: 'thinking', text: '' }

  return { parts: [...parts, added], added }
}

export const withThinkingDelta = (parts: readonly ChatPart[], delta: string): Folded => {
  const last = parts.at(-1)

  // A block that already has a duration is closed: a late delta belongs to nothing
  if (last?.type !== 'thinking' || last.durationMs !== undefined) {
    return unchanged(parts)
  }

  const grown: ChatPart = { ...last, text: last.text + delta }

  return { parts: [...parts.slice(0, -1), grown], grown }
}

export type ThinkingEnd = {
  /** The adapter's final text, which is authoritative over the deltas that built it. */
  text: string
  /** First thinking token to last; the clock lives in the run, not here. */
  durationMs: number
  signature?: string
  redacted?: boolean
}

export const withThinkingEnd = (parts: readonly ChatPart[], end: ThinkingEnd): Folded => {
  const last = parts.at(-1)

  if (last?.type !== 'thinking') {
    return unchanged(parts)
  }

  const grown: ChatPart = {
    ...last,
    text: end.text,
    durationMs: end.durationMs,
    ...(end.signature ? { signature: end.signature } : {}),
    ...(end.redacted ? { redacted: true } : {}),
  }

  return { parts: [...parts.slice(0, -1), grown], grown }
}

/**
 * Some adapters never emit an end event; the first event that is not thinking closes the block, and
 * how long it took is all that is left to write.
 */
export const withThinkingDuration = (parts: readonly ChatPart[], durationMs: number): Folded => {
  const last = parts.at(-1)

  if (last?.type !== 'thinking' || last.durationMs !== undefined) {
    return unchanged(parts)
  }

  const grown: ChatPart = { ...last, durationMs }

  return { parts: [...parts.slice(0, -1), grown], grown }
}

/** A call the model made; its id is the provider's, which a replayed transcript must name. */
export const withToolCall = (parts: readonly ChatPart[], call: ToolCall): Folded => {
  const added: ChatPart = {
    id: call.id,
    type: 'tool',
    name: call.name,
    input: JSON.stringify(call.arguments, null, 2),
  }

  return { parts: [...parts, added], added }
}

export type ToolOutcome = {
  output: string
  isError?: boolean
  durationMs?: number
  /** Pages a web tool found, drawn as cards beside the call. */
  sources?: readonly ChatSource[]
  /** Pictures the call returned, replayed as blocks on the tool result. */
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

/**
 * A call a script made, drawn inside the card of the tool that ran it. Like a source card this is
 * display only, so the parent's own output and timing stay as they are; the call is matched by id so
 * a later update replaces the line instead of appending a second one.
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
  const next = at < 0 ? [...calls, call] : calls.map((entry, i) => (i === at ? call : entry))
  const grown: ChatToolPart = { ...part, calls: next }

  return { parts: parts.map((entry, i) => (i === index ? grown : entry)), grown }
}

/** The line a call gets when the run ended before the tool said anything. */
export const unclosedToolOutput = '[aborted before the tool returned a result]'

/**
 * Calls still running when a run ends. The card would spin forever and a replay has no result to
 * pair with the call, so each one is closed with a note. A call inside a script is closed the same
 * way: its parent's card would otherwise keep saying "running" for a run that is gone.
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

/** A part the run builds itself and numbers (`p…`): a notice, a declaration list. */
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
