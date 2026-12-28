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

export type PromptState = {
  /** What the frozen system prompt was built from. */
  inputs: PromptInputDigests
  /** The context update the next request appends; null while the inputs match the baseline. */
  updates: string | null
}

type PromptStateRow = { inputs: string; updates: string | null }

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
    .prepare('select inputs, updates from prompt_state where session_id = ?')
    .get(sessionId) as PromptStateRow | undefined

  if (!row) {
    return undefined
  }

  const inputs = digestsOf(row.inputs)

  return inputs ? { inputs, updates: row.updates } : undefined
}

export const readPromptUpdates = (sessionId: string): string | null =>
  (
    chatDatabase()
      .prepare('select updates from prompt_state where session_id = ?')
      .get(sessionId) as { updates: string | null } | undefined
  )?.updates ?? null

export const savePromptState = (
  sessionId: string,
  inputs: PromptInputDigests,
  updates: string | null,
) => {
  chatDatabase()
    .prepare(
      `insert into prompt_state (session_id, inputs, updates) values (?, ?, ?)
       on conflict(session_id) do update set inputs = excluded.inputs, updates = excluded.updates`,
    )
    .run(sessionId, JSON.stringify(inputs), updates)
}
