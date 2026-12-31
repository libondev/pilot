import type {
  ChatEvent,
  ChatHistory,
  ChatMessage,
  ChatMessageOp,
  ChatRunState,
  ChatSession,
  ChatSessionMeta,
  ChatSessionState,
  ChatSessionSummary,
  ChatSubagentSummary,
} from '../../shared/chat/chat.js'
import {
  listChatContainers,
  listChatSessions,
  listChildIdsByParent,
  listChildSessions,
  readChatSessionMeta,
} from '../../shared/chat/chat-store.js'
import { wireCompactionOf, wireMessageOf, wirePartOf } from '../../shared/chat/chat-wire.js'
import { historyEntryOf, pageOfMessages } from '../../shared/chat/chat.js'
import { storedPauseKinds, storedPausesOfSession } from '../../shared/chat/pauses.js'
import { listSharedNotes, listSharedTasks } from '../../shared/chat/shared-store.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { broadcastToWindows } from './broadcast.js'
import { approvalFromPauses, approvalPauseOf } from './chat-approval.js'
import { limitPauseOf } from './chat-limits.js'
import { questionnaireFromPauses, questionnaireOf } from './chat-questions.js'
import { queuedPromptsOf } from './chat-queue.js'
import { bumpRevision, findRuntime, revisionOf, runOf } from './chat-runtime.js'
import { logError } from './log.js'
import { pauseKindOf } from './pause-registry.js'

/** Conversation on screen per window, or parked here while minimized. */
const viewing = new Map<number, string>()
const suspended = new Map<number, string>()

export const setActiveSession = (windowId: number, sessionId: string | null) => {
  suspended.delete(windowId)

  if (sessionId) {
    viewing.set(windowId, sessionId)
  } else {
    viewing.delete(windowId)
  }
}

export const activeSessionOf = (windowId: number) =>
  viewing.get(windowId) ?? suspended.get(windowId) ?? null

/** Stops counting a window as a viewer; the reply that lands meanwhile stays unread. */
export const suspendActiveSession = (windowId: number) => {
  const sessionId = viewing.get(windowId)

  if (sessionId) {
    viewing.delete(windowId)
    suspended.set(windowId, sessionId)
  }
}

/** Puts the page back only when the renderer has not reported a newer one already. */
export const resumeActiveSession = (windowId: number) => {
  const sessionId = suspended.get(windowId)

  if (sessionId) {
    suspended.delete(windowId)

    if (!viewing.has(windowId)) {
      viewing.set(windowId, sessionId)
    }
  }
}

export const isBeingViewed = (sessionId: string) => [...viewing.values()].includes(sessionId)

export const broadcastChatEvent = (event: ChatEvent) =>
  broadcastToWindows(ipcChannels.chat.event, event)

// `running` and `waiting` are live claims and pauses of this process, which exist before the run's
// lease row does; the store only holds what has landed in the database.
export const listSummaries = (): ChatSessionSummary[] => {
  const pauses = storedPauseKinds()
  const childrenByParent = listChildIdsByParent()

  return listChatSessions().map((session) => {
    const childIds = childrenByParent.get(session.id) ?? []
    const running =
      runOf(session.id) !== undefined || childIds.some((childId) => runOf(childId) !== undefined)
    const ownWaiting = pauseKindOf(session.id) ?? pauses.get(session.id)
    let waiting = ownWaiting ?? null

    if (!waiting) {
      for (const childId of childIds) {
        const childWaiting = pauseKindOf(childId) ?? pauses.get(childId)

        if (childWaiting) {
          waiting = childWaiting
          break
        }
      }
    }

    return {
      ...session,
      running,
      waiting,
    }
  })
}

export const listSubagentSummaries = (parentSessionId: string): ChatSubagentSummary[] => {
  const children = listChildSessions(parentSessionId)

  if (children.length === 0) {
    return []
  }

  const pauses = storedPauseKinds(children.map((child) => child.id))

  return children.map((child) => ({
    ...child,
    running: runOf(child.id) !== undefined,
    waiting: pauseKindOf(child.id) ?? pauses.get(child.id) ?? null,
  }))
}

export const emitSubagents = (
  parentSessionId: string,
  options?: { broadcastSessions?: boolean },
) => {
  try {
    broadcastChatEvent({
      type: 'subagents',
      parentSessionId,
      subagents: listSubagentSummaries(parentSessionId),
    })

    if (options?.broadcastSessions !== false) {
      broadcastSessions()
    }
  } catch (error) {
    logError('chat', 'failed to list subagents', error)
  }
}

export const emitSharedNotes = (sessionId: string) => {
  try {
    broadcastChatEvent({
      type: 'shared-notes',
      sessionId,
      notes: listSharedNotes(sessionId),
    })
  } catch (error) {
    logError('chat', 'failed to list shared notes', error)
  }
}

export const emitSharedTasks = (sessionId: string) => {
  try {
    broadcastChatEvent({
      type: 'shared-tasks',
      sessionId,
      tasks: listSharedTasks(sessionId),
    })
  } catch (error) {
    logError('chat', 'failed to list shared tasks', error)
  }
}

export const emitSharedBoard = (sessionId: string) => {
  broadcastChatEvent({ type: 'shared-board', sessionId })
}

export const broadcastSessions = () => {
  try {
    broadcastChatEvent({ type: 'sessions', sessions: listSummaries() })
  } catch (error) {
    logError('chat', 'failed to list sessions', error)
  }
}

export const broadcastContainers = () => {
  try {
    broadcastChatEvent({ type: 'containers', containers: listChatContainers() })
  } catch (error) {
    logError('chat', 'failed to list containers', error)
  }
}

/** Drops an image's bytes: the renderer asks for them by part id when it first draws the picture. */
export const messageRefOf = (message: ChatMessage): ChatMessage => wireMessageOf(message)

const metaOf = (session: ChatSession | ChatSessionMeta): ChatSessionMeta => {
  let base: ChatSessionMeta

  if ('messages' in session) {
    const { messages: _messages, ...meta } = session
    base = meta
  } else {
    base = session
  }

  const compaction = wireCompactionOf(base.compaction)

  return compaction ? { ...base, compaction } : base
}

const runStateOf = (sessionId: string): ChatRunState => {
  const run = runOf(sessionId)
  const runtime = findRuntime(sessionId)
  const liveQuestionnaire = questionnaireOf(sessionId)
  const liveApproval = approvalPauseOf(sessionId)
  const storedPauses =
    !run && (!liveQuestionnaire || !liveApproval) ? storedPausesOfSession(sessionId) : undefined

  return {
    streaming: Boolean(run),
    compacting: run?.compacting === true || runtime?.claim?.kind === 'compaction',
    queue: queuedPromptsOf(sessionId),
    replyId: run?.replyId,
    // Explicit, so a settled run drops the previous turn's clock instead of the renderer merging it
    // into the next one.
    startedAt: run?.startedAt,
    resumeDurationMs: run?.resumeDurationMs,
    durationMs: run?.durationMs,
    parts: (run?.parts ?? []).map(wirePartOf),
    error: runtime?.error,
    retrying: runtime?.retry,
    // A pause of a run this process still holds comes from memory; one left by a process that died
    // is read back from its row, and is offered only while no run is live
    questionnaire:
      liveQuestionnaire ?? (storedPauses ? questionnaireFromPauses(storedPauses) : undefined),
    pause: limitPauseOf(sessionId),
    approval: liveApproval ?? (storedPauses ? approvalFromPauses(storedPauses) : undefined),
  }
}

/** Any event carrying the full parts must go out after the chunk those parts already contain. */
export const flushRunDeltas = (id: string) => {
  runOf(id)?.flushDeltas?.()
}

const historyOf = (session: ChatSession, hasEarlier: boolean): ChatHistory => ({
  hasEarlier,
  entries: session.messages.map(historyEntryOf),
})

const stateWith = (
  session: ChatSession,
  messages: ChatSession['messages'],
  history: ChatHistory,
): ChatSessionState => {
  flushRunDeltas(session.id)
  const compaction = wireCompactionOf(session.compaction)

  return {
    session: {
      ...session,
      ...(compaction ? { compaction } : {}),
      messages,
      history,
    },
    revision: revisionOf(session.id),
    ...runStateOf(session.id),
  }
}

/** The store already split the window and wired image refs; no message is parsed twice here. */
export const stateOfWindow = (session: ChatSession, history: ChatHistory): ChatSessionState =>
  stateWith(session, session.messages, history)

const sendSessionEvent = (session: ChatSession | ChatSessionMeta) => {
  flushRunDeltas(session.id)

  broadcastChatEvent({
    type: 'session',
    sessionId: session.id,
    revision: bumpRevision(session.id),
    session: metaOf(session),
  })
}

const sendRunEvent = (sessionId: string) => {
  flushRunDeltas(sessionId)

  broadcastChatEvent({
    type: 'run',
    sessionId,
    revision: bumpRevision(sessionId),
    run: runStateOf(sessionId),
  })
}

/** The durable half changed; the transcript is not part of this event. */
export const emitSession = (session: ChatSession | ChatSessionMeta) => {
  sendSessionEvent(session)

  if (session.parentSessionId) {
    emitSubagents(session.parentSessionId)
  }
}

export const emitRun = (sessionId: string) => {
  sendRunEvent(sessionId)

  const parentId = readChatSessionMeta(sessionId)?.parentSessionId

  if (parentId) {
    emitSubagents(parentId)
  }
}

/** The queue is part of the run's transient state, so a queue change re-sends only that half. */
export const emitQueue = (id: string) => {
  if (readChatSessionMeta(id)) {
    emitRun(id)
  }
}

export const emitMessages = (sessionId: string, ops: ChatMessageOp[]) => {
  flushRunDeltas(sessionId)

  broadcastChatEvent({ type: 'messages', sessionId, revision: bumpRevision(sessionId), ops })
}

/** The transcript was cut or replaced whole; the renderer starts its copy from this list. */
export const emitMessagesReset = (session: ChatSession) => {
  const page = pageOfMessages(session.messages)

  emitMessages(session.id, [
    {
      op: 'reset',
      messages: page.messages.map(messageRefOf),
      history: historyOf(session, page.hasEarlier),
    },
  ])
}

export const emitState = (session: ChatSession) => {
  sendSessionEvent(session)
  sendRunEvent(session.id)

  if (session.parentSessionId) {
    emitSubagents(session.parentSessionId)
  }
}

/** Reads the session back and re-emits it, for work that wrote rows outside the turn runner. */
export const refreshSession = (id: string) => {
  const meta = readChatSessionMeta(id)

  if (meta) {
    emitSession(meta)

    if (!meta.parentSessionId) {
      broadcastSessions()
    }
  }
}
