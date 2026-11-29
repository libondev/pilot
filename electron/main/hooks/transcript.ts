import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { readChatSession, sessionUpdatedAt } from '../../../shared/chat/chat-store.js'
import { redactSecrets } from '../../../shared/core/redact.js'
import { dataPath } from '../../../shared/storage/json-file.js'

const cache = new Map<string, { updatedAt: string; mtimeMs: number; size: number; file: string }>()
const transcriptLimit = 1_000_000

/** Keeps the newest lines when a transcript would otherwise exceed the export budget. */
const capTranscriptLines = (lines: readonly string[]): readonly string[] => {
  const budget = transcriptLimit - 200
  const kept: string[] = []
  let total = 0

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!
    const size = line.length + 1

    if (total + size > budget) {
      break
    }

    kept.unshift(line)
    total += size
  }

  if (kept.length === lines.length) {
    return lines
  }

  if (!kept.length) {
    return lines.length ? [lines[lines.length - 1]!.slice(-budget)] : []
  }

  return [`[transcript truncated; showing last ${total} characters]`, ...kept]
}

/**
 * Pilot stores conversations in SQLite, but hook scripts read `transcript_path`: a read-only snapshot
 * is exported just before dispatch so those scripts keep working.
 */
const writeTranscript = (file: string, lines: readonly string[]) => {
  writeFileSync(file, lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 })

  try {
    chmodSync(file, 0o600)
  } catch {
    // Windows relies on the user profile ACL; chmod is best-effort there
  }

  return statSync(file)
}

/** Exports an in-memory transcript, used by sub-agents that have no SQLite session of their own. */
export const transcriptPathForMessages = (
  agentId: string,
  messages: readonly { role: string; content: unknown; timestamp?: number }[],
): string => {
  const dir = dataPath('transcripts')
  mkdirSync(dir, { recursive: true })

  const file = path.join(dir, `${agentId}.agent.jsonl`)
  const lines = messages.map((message) => redactSecrets(JSON.stringify(message)))

  writeTranscript(file, capTranscriptLines(lines))
  return file
}

export const transcriptPathFor = (sessionId: string): string => {
  const dir = dataPath('transcripts')
  mkdirSync(dir, { recursive: true })

  const file = path.join(dir, `${sessionId}.jsonl`)
  const cached = cache.get(sessionId)
  // The cheap read comes first: a cached transcript must not cost a full message-table scan
  const updatedAt = sessionUpdatedAt(sessionId)
  let stats: ReturnType<typeof statSync> | undefined

  try {
    stats = statSync(file)
  } catch {
    stats = undefined
  }

  if (
    cached &&
    stats &&
    cached.updatedAt === updatedAt &&
    cached.mtimeMs === stats.mtimeMs &&
    cached.size === stats.size &&
    cached.file === file
  ) {
    return file
  }

  const session = readChatSession(sessionId, { unfinished: true })
  const lines = (session?.messages ?? []).map((message) => redactSecrets(JSON.stringify(message)))
  const written = writeTranscript(file, capTranscriptLines(lines))

  if (session) {
    cache.set(sessionId, {
      updatedAt: session.updatedAt,
      mtimeMs: written.mtimeMs,
      size: written.size,
      file,
    })
  } else {
    cache.delete(sessionId)
  }

  return file
}
