import type { ChatPart, ChatToolPart } from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { isRecord } from '../core/guards.js'
import { chatDatabase, transaction } from './chat-db.js'
import { parseJsonArray, storeParts } from './chat-message-row.js'
import { messageMetaOf } from './chat.js'
import { toolResultText } from './tool-result.js'

/** Whether a crashed call may run again without changing anything: `safe` only reads. */
export type ToolReplay = 'safe' | 'unsafe'

export type ToolIntentRecord = {
  runId: string
  messageId: string
  callId: string
  toolName: string
  replay: ToolReplay
}

const interruptedPrefix = '[interrupted] '

const interruptionOf = (replay: ToolReplay | null) => {
  if (replay === null) {
    return `${interruptedPrefix}The process stopped before this tool call started, so it did not run.`
  }

  if (replay === 'safe') {
    return `${interruptedPrefix}The process stopped while this tool call was running. It only reads, so running it again is safe.`
  }

  return `${interruptedPrefix}The process stopped while this tool call was running. Its outcome is unknown: it may or may not have taken effect.`
}

export const recordToolIntents = (intents: readonly ToolIntentRecord[]) =>
  transaction(() => {
    if (!intents.length) {
      return
    }

    const db = chatDatabase()
    const startedAt = new Date().toISOString()
    const insert = db.prepare(
      `insert into tool_intents (run_id, message_id, call_id, tool_name, replay, started_at)
       values (?, ?, ?, ?, ?, ?)
       on conflict (message_id, call_id) do update set
         run_id = excluded.run_id, tool_name = excluded.tool_name,
         replay = excluded.replay, started_at = excluded.started_at`,
    )

    for (const intent of intents) {
      insert.run(
        intent.runId,
        intent.messageId,
        intent.callId,
        intent.toolName,
        intent.replay,
        startedAt,
      )
    }
  })

export const clearToolIntents = (runId: string, db: DatabaseSync = chatDatabase()) => {
  db.prepare('delete from tool_intents where run_id = ?').run(runId)
}

type IntentRow = { call_id: string; tool_name: string; replay: ToolReplay }

type StoredToolCall = { id: string; name: string }

const toolCallsOf = (entry: unknown): StoredToolCall[] => {
  if (!isRecord(entry) || entry.role !== 'assistant' || !Array.isArray(entry.content)) {
    return []
  }

  return entry.content.flatMap((block) => {
    if (!isRecord(block) || block.type !== 'toolCall' || typeof block.id !== 'string') {
      return []
    }

    return [{ id: block.id, name: typeof block.name === 'string' ? block.name : '' }]
  })
}

const answeredCallsOf = (entries: readonly unknown[]) =>
  new Set(
    entries.flatMap((entry) =>
      isRecord(entry) && entry.role === 'toolResult' && typeof entry.toolCallId === 'string'
        ? [entry.toolCallId]
        : [],
    ),
  )

/**
 * Closes what a dead process left open. The call cannot be rerun here, so the transcript and the
 * cards say how far it got; the model finds an answer waiting instead of a request that never ends.
 */
export const repairInterruptedReply = (
  db: DatabaseSync,
  run: { id: string; message_id: string },
) => {
  const row = db
    .prepare('select parts, transcript from messages where id = ?')
    .get(run.message_id) as { parts: string | null; transcript: string | null } | undefined

  if (!row) {
    clearToolIntents(run.id, db)

    return
  }

  const intents = new Map(
    (
      db
        .prepare('select call_id, tool_name, replay from tool_intents where run_id = ?')
        .all(run.id) as IntentRow[]
    ).map((intent) => [intent.call_id, intent]),
  )
  const entries = parseJsonArray(row.transcript)
  /** Call id → the interruption text, for the cards to carry the same words as the transcript. */
  const added = new Map<string, string>()
  let nextTranscript = row.transcript

  if (entries) {
    // Only the last assistant message can still wait for results: every earlier round stored them
    let at = entries.length - 1
    let assistant: unknown

    while (at >= 0) {
      assistant = entries[at]

      if (isRecord(assistant) && assistant.role === 'assistant') {
        break
      }

      at -= 1
    }

    const calls = at >= 0 ? toolCallsOf(assistant) : []
    const answered = answeredCallsOf(entries.slice(at + 1))

    for (const call of calls) {
      if (answered.has(call.id)) {
        continue
      }

      const text = interruptionOf(intents.get(call.id)?.replay ?? null)

      added.set(call.id, text)
      entries.push({
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: 'text', text: toolResultText(call.name, text) }],
        isError: true,
        timestamp: Date.now(),
      })
    }

    if (added.size) {
      nextTranscript = JSON.stringify(entries)
    }
  }

  const parts = parseJsonArray(row.parts) as ChatPart[] | undefined
  let nextParts: string | null | undefined
  let nextMeta: ReturnType<typeof messageMetaOf> | undefined

  if (parts) {
    let changed = false
    const repaired = parts.map((part): ChatPart => {
      if (part.type !== 'tool') {
        return part
      }

      const stale = part.calls?.some((call) => call.status === 'running') === true
      const open = part.output === undefined

      if (!open && !stale) {
        return part
      }

      changed = true

      const grown: ChatToolPart = {
        ...part,
        ...(open
          ? {
              output: added.get(part.id) ?? interruptionOf(intents.get(part.id)?.replay ?? null),
              isError: true,
            }
          : {}),
        ...(stale
          ? {
              calls: part.calls?.map((call) =>
                call.status === 'running' ? { ...call, status: 'cancelled' as const } : call,
              ),
            }
          : {}),
      }

      return grown
    })

    if (changed) {
      nextParts = storeParts(db, run.message_id, repaired, 'merge')
      nextMeta = messageMetaOf('assistant', repaired)
    }
  }

  if (nextParts !== undefined && nextMeta) {
    db.prepare(
      `update messages
          set parts = ?, transcript = ?, shown_len = ?, toc_preview = ?, image_count = ?, tool_call_count = ?
        where id = ?`,
    ).run(
      nextParts,
      nextTranscript,
      nextMeta.shownLen,
      nextMeta.tocPreview,
      nextMeta.imageCount,
      nextMeta.toolCallCount,
      run.message_id,
    )
  } else if (nextTranscript !== row.transcript) {
    db.prepare('update messages set transcript = ? where id = ?').run(
      nextTranscript,
      run.message_id,
    )
  }

  clearToolIntents(run.id, db)
}
