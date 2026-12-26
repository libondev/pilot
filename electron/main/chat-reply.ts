import type { ChatEvent, ChatNestedCall, ChatPart } from '../../shared/chat/chat.js'
import type { Folded } from './chat-parts.js'
import type { ChatRun } from './chat-runtime.js'
import { saveReplyParts } from '../../shared/chat/chat-store.js'
import { wirePartOf } from '../../shared/chat/chat-wire.js'
import { createDeltaBuffer } from './chat-delta.js'
import {
  withNestedCall,
  withOpenToolsClosed,
  withTextDelta,
  withThinkingDelta,
  withToolChildSession,
} from './chat-parts.js'
import { isClaimedBy, runtimeOf } from './chat-runtime.js'
import { logError } from './log.js'

/**
 * The reply being written: its parts, the text accumulated for the transcript, and the persistence
 * and broadcast the renderer reads them through. Every fold replaces the list and lands here once.
 */
export type ReplyWriter = {
  parts: () => ChatPart[]
  setParts: (next: ChatPart[]) => void
  /** All the words written so far, deltas and the adapter's unstreamed content alike. */
  text: () => string
  appendText: (delta: string) => void
  appendThinking: (delta: string) => boolean
  emit: (part: ChatPart) => void
  commit: (folded: Folded) => Folded
  flush: () => void
  snapshot: (force?: boolean) => void
  /** Calls a script made are flushed together at the end of the tick that produced them. */
  showNestedCall: (parentId: string, call: ChatNestedCall) => void
  flushNestedShows: () => void
  /** Links a tool part (`explore` / `worker`) to its persisted child subagent session. */
  attachChildSession: (callId: string, childSessionId: string) => void
  /** Closes calls the run never answered and emits each closed part. */
  closeOpenTools: () => ChatPart[]
}

export const createReplyWriter = (deps: {
  sessionId: string
  runId: string
  run: ChatRun
  broadcast: (event: ChatEvent) => void
  bumpRevision: (id: string) => number
  /** Writes the answer streaming right now beside the parts, on the same cadence. */
  savePartial: () => void
}): ReplyWriter => {
  const { sessionId, runId, run, broadcast, bumpRevision } = deps
  const partsSnapshotIntervalMs = 1000
  let parts = run.parts
  let text = ''
  let lastPartsSnapshot = 0

  const isActive = () => isClaimedBy(sessionId, run)

  const setParts = (next: ChatPart[]) => {
    parts = next
    run.parts = next
  }

  const deltas = createDeltaBuffer((partId, delta) => {
    if (!isActive()) {
      return
    }

    broadcast({ type: 'delta', sessionId, partId, delta, revision: bumpRevision(sessionId) })
  })

  run.flushDeltas = deltas.flush

  const snapshot = (force = false) => {
    if (!isActive()) {
      return
    }

    const now = Date.now()

    if (!force && now - lastPartsSnapshot < partsSnapshotIntervalMs) {
      return
    }

    lastPartsSnapshot = now

    try {
      saveReplyParts(runId, parts)
    } catch (error) {
      logError('chat', 'failed to snapshot the reply', error)
    }

    deps.savePartial()
  }

  runtimeOf(sessionId).flusher = () => snapshot(true)

  const hasImagePayload = (part: ChatPart) =>
    part.type === 'image' ||
    part.type === 'output-image' ||
    (part.type === 'tool' && Boolean(part.images?.length)) ||
    (part.type === 'prompt' && Boolean(part.images?.length))

  const emit = (part: ChatPart) => {
    if (!isActive()) {
      return
    }

    deltas.flush()

    // Persist image bytes before broadcasting the stripped ref so renderer image fetches hit SQLite.
    if (hasImagePayload(part)) {
      snapshot(true)
    }

    broadcast({
      type: 'part',
      sessionId,
      part: wirePartOf(part),
      revision: bumpRevision(sessionId),
    })

    if (!hasImagePayload(part)) {
      snapshot()
    }
  }

  /** Applies one fold and sends whichever part it changed, so a call site cannot forget the second half. */
  const commit = (folded: Folded) => {
    setParts(folded.parts)

    const changed = folded.grown ?? folded.added

    if (changed) {
      emit(changed)
    }

    return folded
  }

  const pendingNestedShows = new Map<string, ChatNestedCall[]>()
  let nestedShowsQueued = false

  const flushNestedShows = () => {
    nestedShowsQueued = false

    for (const [parentId, calls] of pendingNestedShows) {
      let next = parts
      let grown: ChatPart | undefined

      for (const call of calls) {
        const folded = withNestedCall(next, parentId, call)

        next = folded.parts
        grown = folded.grown ?? grown
      }

      setParts(next)

      // The last state of the parent carries every call it received in this burst
      if (grown) {
        emit(grown)
      }
    }

    pendingNestedShows.clear()
  }

  const showNestedCall = (parentId: string, call: ChatNestedCall) => {
    pendingNestedShows.set(parentId, [...(pendingNestedShows.get(parentId) ?? []), call])

    if (!nestedShowsQueued) {
      nestedShowsQueued = true
      queueMicrotask(flushNestedShows)
    }
  }

  const appendText = (delta: string) => {
    text += delta

    const folded = withTextDelta(parts, delta)

    setParts(folded.parts)

    if (folded.added) {
      // The first chunk arrives with the part that carries it, so it is not sent twice
      emit(folded.added)

      return
    }

    if (!folded.grown) {
      return
    }

    snapshot()
    // Only the new chunk crosses IPC: sending the accumulated text would be quadratic in bytes
    deltas.push(folded.grown.id, delta)
  }

  const appendThinking = (delta: string) => {
    const folded = withThinkingDelta(parts, delta)

    if (!folded.added && !folded.grown) {
      return false
    }

    setParts(folded.parts)

    if (folded.added) {
      emit(folded.added)

      return true
    }

    snapshot()
    deltas.push(folded.grown!.id, delta)

    return true
  }

  const closeOpenTools = () => {
    const closed = withOpenToolsClosed(parts)

    setParts(closed.parts)

    for (const part of closed.closed) {
      emit(part)
    }

    return closed.closed
  }

  const attachChildSession = (callId: string, childSessionId: string) => {
    commit(withToolChildSession(parts, callId, childSessionId))
  }

  return {
    parts: () => parts,
    setParts,
    text: () => text,
    appendText,
    appendThinking,
    emit,
    commit,
    flush: deltas.flush,
    snapshot,
    showNestedCall,
    flushNestedShows,
    attachChildSession,
    closeOpenTools,
  }
}
