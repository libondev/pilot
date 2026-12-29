import type { DatabaseSync } from 'node:sqlite'
import { isRecord } from '../core/guards.js'
import { chatDatabase } from './chat-db.js'

/** Fingerprints of the system-prompt sections a conversation can see change after it started. */
export type PromptInputDigests = {
  custom: string
  agent: string
  instructions: string
  skills: string
  toolGuidelines: string
  deferredTools: string
  unavailableTools: string
  delegation: string
  subagentContext: string
}

type PromptState = {
  /** What the frozen system prompt was built from. */
  inputs: PromptInputDigests
  /** The context update the next request appends; null while the inputs match the baseline. */
  updates: string | null
  /** The last message seq the conversation held when `updates` was rendered. */
  updateSeq: number | null
}

export type PromptUpdate = {
  text: string
  seq: number | null
}

type PromptStateRow = { inputs: string; updates: string | null; update_seq: number | null }

const digestsOf = (raw: string): PromptInputDigests | undefined => {
  try {
    const parsed: unknown = JSON.parse(raw)

    if (!isRecord(parsed)) {
      return undefined
    }

    const {
      custom,
      agent,
      instructions,
      skills,
      toolGuidelines,
      deferredTools,
      unavailableTools,
      delegation,
      subagentContext,
    } = parsed

    if (
      typeof custom !== 'string' ||
      typeof agent !== 'string' ||
      typeof instructions !== 'string' ||
      typeof skills !== 'string' ||
      typeof toolGuidelines !== 'string' ||
      typeof deferredTools !== 'string' ||
      typeof unavailableTools !== 'string' ||
      typeof delegation !== 'string' ||
      typeof subagentContext !== 'string'
    ) {
      return undefined
    }

    return {
      custom,
      agent,
      instructions,
      skills,
      toolGuidelines,
      deferredTools,
      unavailableTools,
      delegation,
      subagentContext,
    }
  } catch {
    return undefined
  }
}

export const readPromptState = (sessionId: string): PromptState | undefined => {
  const row = chatDatabase()
    .prepare('select inputs, updates, update_seq from prompt_state where session_id = ?')
    .get(sessionId) as PromptStateRow | undefined

  if (!row) {
    return undefined
  }

  const inputs = digestsOf(row.inputs)

  return inputs ? { inputs, updates: row.updates, updateSeq: row.update_seq } : undefined
}

export const readPromptUpdate = (sessionId: string): PromptUpdate | null => {
  const row = chatDatabase()
    .prepare('select updates, update_seq from prompt_state where session_id = ?')
    .get(sessionId) as { updates: string | null; update_seq: number | null } | undefined

  return row?.updates ? { text: row.updates, seq: row.update_seq } : null
}

export const savePromptState = (
  sessionId: string,
  inputs: PromptInputDigests,
  updates: string | null,
  updateSeq: number | null,
) => {
  chatDatabase()
    .prepare(
      `insert into prompt_state (session_id, inputs, updates, update_seq) values (?, ?, ?, ?)
       on conflict(session_id) do update set inputs = excluded.inputs, updates = excluded.updates,
         update_seq = excluded.update_seq`,
    )
    .run(sessionId, JSON.stringify(inputs), updates, updateSeq)
}

/** Drops the update whose turn a cut removed: the next run renders and places it anew. */
export const dropPromptUpdatePast = (db: DatabaseSync, sessionId: string, maxSeq: number) => {
  db.prepare(
    'update prompt_state set updates = null, update_seq = null where session_id = ? and update_seq > ?',
  ).run(sessionId, maxSeq)
}
