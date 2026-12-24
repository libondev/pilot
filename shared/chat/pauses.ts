import type { ChatPart, ChatToolPart } from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { isRecord } from '../core/guards.js'
import { chatDatabase } from './chat-db.js'
import { storeParts } from './chat-message-row.js'
import { toolResultText } from './tool-result.js'

/** The pauses the user can answer; a budget pause lives only as long as the run that hit its limit. */
export type PausedKind = 'question' | 'approval'

export type StoredPause = {
  requestId: string
  sessionId: string
  messageId: string
  kind: PausedKind
  /** The tool call the answer belongs to, when there is one. */
  callId: string | null
  payload: unknown
  /** The scope an approval "always" rule names; null when none can be stored. */
  scope: string | null
}

type PauseRow = {
  request_id: string
  session_id: string
  message_id: string
  kind: PausedKind
  call_id: string | null
  payload: string
  scope: string | null
}

const storedPauseOf = (row: PauseRow | undefined): StoredPause | undefined => {
  if (!row) {
    return undefined
  }

  let payload: unknown

  try {
    payload = JSON.parse(row.payload)
  } catch {
    return undefined
  }

  return {
    requestId: row.request_id,
    sessionId: row.session_id,
    messageId: row.message_id,
    kind: row.kind,
    callId: row.call_id,
    payload,
    scope: row.scope,
  }
}

/** The row goes on the reply the run is writing: a pause only ever exists inside one. */
export const saveStoredPause = (input: {
  requestId: string
  sessionId: string
  kind: PausedKind
  callId?: string
  payload: unknown
  scope?: string | null
}) =>
  chatDatabase()
    .prepare(
      `insert or replace into pauses
         (request_id, session_id, message_id, kind, call_id, payload, scope, created_at)
       select ?, ?, id, ?, ?, ?, ?, ?
         from messages where session_id = ? and role = 'assistant'
        order by seq desc limit 1`,
    )
    .run(
      input.requestId,
      input.sessionId,
      input.kind,
      input.callId ?? null,
      JSON.stringify(input.payload),
      input.scope ?? null,
      new Date().toISOString(),
      input.sessionId,
    )

export const removeStoredPause = (requestId: string) => {
  chatDatabase().prepare('delete from pauses where request_id = ?').run(requestId)
}

export const storedPauseByRequest = (requestId: string): StoredPause | undefined =>
  storedPauseOf(
    chatDatabase().prepare('select * from pauses where request_id = ?').get(requestId) as
      | PauseRow
      | undefined,
  )

export const storedPausesOfSession = (sessionId: string, kind?: PausedKind): StoredPause[] =>
  chatDatabase()
    .prepare(
      `select * from pauses where session_id = ? and (? is null or kind = ?) order by created_at`,
    )
    .all(sessionId, kind ?? null, kind ?? null)
    .flatMap((row) => {
      const pause = storedPauseOf(row as PauseRow)

      return pause ? [pause] : []
    })

/** The earliest stored pause kind of every conversation, in one query. */
export const storedPauseKinds = (): Map<string, PausedKind> => {
  const rows = chatDatabase()
    .prepare(
      `select session_id, kind from (
         select session_id, kind, row_number() over (partition by session_id order by created_at) as rn
           from pauses
       ) where rn = 1`,
    )
    .all() as { session_id: string; kind: PausedKind }[]

  return new Map(rows.map((row) => [row.session_id, row.kind]))
}

export const storedPauseKindOf = (sessionId: string): PausedKind | undefined => {
  const row = chatDatabase()
    .prepare('select kind from pauses where session_id = ? order by created_at limit 1')
    .get(sessionId) as { kind: PausedKind } | undefined

  return row?.kind
}

/** A new run answers the conversation afresh; a pause nobody answered belongs to the old one. */
export const clearSessionPauses = (sessionId: string, db: DatabaseSync = chatDatabase()) => {
  db.prepare('delete from pauses where session_id = ?').run(sessionId)
}

const parseArray = (raw: string | null): unknown[] | undefined => {
  if (!raw) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(raw)

    return Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Puts the answer where the interrupted call's placeholder stands, in the transcript and on the card:
 * the next run replays it as the tool's own result, and the window draws the same words.
 */
export const rewritePauseResult = (input: {
  pause: StoredPause
  toolName: string
  output: string
  isError: boolean
}) => {
  const { pause, output, isError } = input
  const db = chatDatabase()
  const row = db
    .prepare('select parts, transcript from messages where id = ?')
    .get(pause.messageId) as { parts: string | null; transcript: string | null } | undefined

  if (!row || !pause.callId) {
    return
  }

  const callId = pause.callId
  const entries = parseArray(row.transcript)
  let nextTranscript = row.transcript

  if (entries) {
    for (let at = entries.length - 1; at >= 0; at -= 1) {
      const entry = entries[at]

      if (!isRecord(entry) || entry.role !== 'toolResult' || entry.toolCallId !== callId) {
        continue
      }

      const name = typeof entry.toolName === 'string' ? entry.toolName : input.toolName

      entries[at] = {
        ...entry,
        content: [{ type: 'text', text: toolResultText(name, output) }],
        isError,
      }
      nextTranscript = JSON.stringify(entries)
      break
    }
  }

  const parts = parseArray(row.parts) as ChatPart[] | undefined
  let nextParts: string | null | undefined

  if (parts) {
    let changed = false
    const rewritten = parts.map((part): ChatPart => {
      if (part.type !== 'tool' || part.id !== callId) {
        return part
      }

      changed = true
      const { isError: _dropped, ...rest } = part

      return {
        ...rest,
        output,
        ...(isError ? { isError: true } : {}),
      } satisfies ChatToolPart
    })

    if (changed) {
      nextParts = storeParts(db, pause.messageId, rewritten, 'merge')
    }
  }

  if (nextParts !== undefined) {
    db.prepare('update messages set parts = ?, transcript = ? where id = ?').run(
      nextParts,
      nextTranscript,
      pause.messageId,
    )
  } else if (nextTranscript !== row.transcript) {
    db.prepare('update messages set transcript = ? where id = ?').run(
      nextTranscript,
      pause.messageId,
    )
  }
}
