import type { SquadBoardEntry, SquadBoardKind, SquadNote } from './chat.js'
import { randomUUID } from 'node:crypto'
import { chatDatabase, transaction } from './chat-db.js'
import { assertSessionId } from './chat-ids.js'

const maxNoteNameLength = 120
const maxNoteContentLength = 200_000
export const maxBoardBodyLength = 8_000
const defaultBoardLimit = 100

/** Trims and enforces the board body length cap, reporting whether truncation occurred. */
export const normalizeBoardBody = (raw: string): { body: string; truncated: boolean } => {
  const trimmed = raw.trim()
  const truncated = trimmed.length > maxBoardBodyLength

  return {
    body: truncated ? trimmed.slice(0, maxBoardBodyLength) : trimmed,
    truncated,
  }
}

type SquadNoteRow = {
  session_id: string
  name: string
  content: string
  author_agent_id: string | null
  author_name: string
  updated_at: string
}

type SquadBoardRow = {
  id: string
  session_id: string
  seq: number
  author_session_id: string | null
  author_agent_id: string | null
  author_name: string
  kind: SquadBoardKind
  body: string
  mentions: string | null
  thread_id: string | null
  target_agent_id: string | null
  reply_to_seq: number | null
  created_at: string
}

const parseMentions = (raw: string | null): string[] | undefined => {
  if (!raw) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(raw)

    if (!Array.isArray(parsed)) {
      return undefined
    }

    const list = parsed.filter(
      (entry): entry is string => typeof entry === 'string' && Boolean(entry),
    )

    return list.length ? list : undefined
  } catch {
    return undefined
  }
}

const noteOf = (row: SquadNoteRow): SquadNote => ({
  sessionId: row.session_id,
  name: row.name,
  content: row.content,
  authorAgentId: row.author_agent_id,
  authorName: row.author_name,
  updatedAt: row.updated_at,
})

const boardOf = (row: SquadBoardRow): SquadBoardEntry => {
  const mentions = parseMentions(row.mentions)

  return {
    id: row.id,
    sessionId: row.session_id,
    seq: row.seq,
    authorSessionId: row.author_session_id,
    authorAgentId: row.author_agent_id,
    authorName: row.author_name,
    kind: row.kind,
    body: row.body,
    ...(mentions ? { mentions } : {}),
    ...(row.thread_id ? { threadId: row.thread_id } : {}),
    ...(row.target_agent_id ? { targetAgentId: row.target_agent_id } : {}),
    ...(row.reply_to_seq === null ? {} : { replyToSeq: Number(row.reply_to_seq) }),
    createdAt: row.created_at,
  }
}

const normalizeNoteName = (name: string): string => {
  const trimmed = name.trim()

  if (!trimmed) {
    throw new Error('A squad note name is required.')
  }

  if (trimmed.length > maxNoteNameLength) {
    throw new Error(`Squad note name must be at most ${maxNoteNameLength} characters.`)
  }

  return trimmed
}

const assertContentLength = (content: string) => {
  if (content.length > maxNoteContentLength) {
    throw new Error(`Squad note content exceeds ${maxNoteContentLength} characters.`)
  }
}

export const hasSquadActivity = (sessionId: string): boolean => {
  const id = assertSessionId(sessionId)
  const db = chatDatabase()

  return Boolean(
    db.prepare('select 1 from squad_notes where session_id = ? limit 1').get(id) ||
    db.prepare('select 1 from squad_board where session_id = ? limit 1').get(id),
  )
}

export const listSquadNotes = (sessionId: string): SquadNote[] =>
  (
    chatDatabase()
      .prepare(
        `select session_id, name, content, author_agent_id, author_name, updated_at
           from squad_notes
          where session_id = ?
          order by updated_at desc, name asc`,
      )
      .all(assertSessionId(sessionId)) as SquadNoteRow[]
  ).map(noteOf)

export const readSquadNote = (sessionId: string, name: string): SquadNote | null => {
  const row = chatDatabase()
    .prepare(
      `select session_id, name, content, author_agent_id, author_name, updated_at
         from squad_notes
        where session_id = ? and name = ?`,
    )
    .get(assertSessionId(sessionId), normalizeNoteName(name)) as SquadNoteRow | undefined

  return row ? noteOf(row) : null
}

export const writeSquadNote = (
  sessionId: string,
  input: {
    name: string
    content: string
    authorAgentId?: string | null
    authorName?: string
    expectedUpdatedAt?: string
  },
): SquadNote => {
  const id = assertSessionId(sessionId)
  const name = normalizeNoteName(input.name)
  assertContentLength(input.content)
  const authorAgentId = input.authorAgentId ?? null
  const authorName = (input.authorName ?? '').trim().slice(0, 120)

  const persist = (): SquadNote => {
    const now = new Date().toISOString()

    chatDatabase()
      .prepare(
        `insert into squad_notes (session_id, name, content, author_agent_id, author_name, updated_at)
         values (?, ?, ?, ?, ?, ?)
         on conflict (session_id, name) do update
           set content = excluded.content,
               author_agent_id = excluded.author_agent_id,
               author_name = excluded.author_name,
               updated_at = excluded.updated_at`,
      )
      .run(id, name, input.content, authorAgentId, authorName, now)

    return {
      sessionId: id,
      name,
      content: input.content,
      authorAgentId,
      authorName,
      updatedAt: now,
    }
  }

  if (input.expectedUpdatedAt === undefined) {
    return persist()
  }

  return transaction(() => {
    const existing = readSquadNote(id, name)

    if (!existing || existing.updatedAt !== input.expectedUpdatedAt) {
      throw new Error(
        `Note "${name}" was updated by another member (${existing ? existing.updatedAt : 'deleted'}). Read the latest version before overwriting.`,
      )
    }

    return persist()
  })
}

export const appendSquadNote = (
  sessionId: string,
  input: {
    name: string
    content: string
    authorAgentId?: string | null
    authorName?: string
  },
): SquadNote =>
  transaction(() => {
    const existing = readSquadNote(sessionId, input.name)

    if (input.content === '' && existing) {
      return existing
    }

    const next = existing ? `${existing.content}\n\n${input.content}` : input.content

    return writeSquadNote(sessionId, { ...input, content: next })
  })

export const renameSquadNote = (
  sessionId: string,
  oldName: string,
  nextName: string,
): SquadNote => {
  const id = assertSessionId(sessionId)
  const from = normalizeNoteName(oldName)
  const to = normalizeNoteName(nextName)

  return transaction(() => {
    const existing = readSquadNote(id, from)

    if (!existing) {
      throw new Error(`Squad note "${from}" was not found.`)
    }

    if (from === to) {
      return existing
    }

    if (readSquadNote(id, to)) {
      throw new Error(`Squad note "${to}" already exists.`)
    }

    chatDatabase()
      .prepare('update squad_notes set name = ? where session_id = ? and name = ?')
      .run(to, id, from)

    return { ...existing, name: to }
  })
}

export const deleteSquadNote = (sessionId: string, name: string): boolean => {
  const result = chatDatabase()
    .prepare('delete from squad_notes where session_id = ? and name = ?')
    .run(assertSessionId(sessionId), normalizeNoteName(name))

  return Number(result.changes) > 0
}

export const listSquadBoard = (
  sessionId: string,
  fromSeq = 1,
  limit = defaultBoardLimit,
): SquadBoardEntry[] => {
  const safeFrom = Number.isFinite(fromSeq) ? Math.max(1, Math.floor(fromSeq)) : 1
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.min(500, Math.floor(limit)))
    : defaultBoardLimit

  return (
    chatDatabase()
      .prepare(
        `select id, session_id, seq, author_session_id, author_agent_id, author_name, kind, body, mentions, thread_id, target_agent_id, reply_to_seq, created_at
           from squad_board
          where session_id = ? and seq >= ?
          order by seq asc
          limit ?`,
      )
      .all(assertSessionId(sessionId), safeFrom, safeLimit) as SquadBoardRow[]
  ).map(boardOf)
}

/** Reads the most recent board entries and returns them in ascending seq order. */
export const listLatestSquadBoard = (
  sessionId: string,
  limit = defaultBoardLimit,
): SquadBoardEntry[] => {
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.min(500, Math.floor(limit)))
    : defaultBoardLimit

  return (
    chatDatabase()
      .prepare(
        `select id, session_id, seq, author_session_id, author_agent_id, author_name, kind, body, mentions, thread_id, target_agent_id, reply_to_seq, created_at
           from squad_board
          where session_id = ?
          order by seq desc
          limit ?`,
      )
      .all(assertSessionId(sessionId), safeLimit) as SquadBoardRow[]
  )
    .reverse()
    .map(boardOf)
}

export const postSquadBoard = (
  sessionId: string,
  input: {
    authorSessionId?: string | null
    authorAgentId?: string | null
    authorName?: string
    kind: SquadBoardKind
    body: string
    mentions?: readonly string[]
    threadId?: string | null
    targetAgentId?: string | null
    replyToSeq?: number | null
  },
): SquadBoardEntry =>
  transaction(() => {
    const db = chatDatabase()
    const rootId = assertSessionId(sessionId)
    const id = randomUUID()
    const now = new Date().toISOString()
    const { body } = normalizeBoardBody(input.body)

    if (!body) {
      throw new Error('A squad board message cannot be empty.')
    }

    const row = db
      .prepare('select coalesce(max(seq), 0) + 1 as next_seq from squad_board where session_id = ?')
      .get(rootId) as { next_seq: number }
    const seq = Number(row.next_seq)
    const authorSessionId = input.authorSessionId ?? null
    const authorAgentId = input.authorAgentId ?? null
    const authorName = (input.authorName ?? '').trim().slice(0, 120)
    const mentions = input.mentions?.length ? [...new Set(input.mentions)] : undefined
    const threadId = input.threadId?.trim() || null
    const targetAgentId = input.targetAgentId?.trim() || null
    const replyRaw = input.replyToSeq
    const replyToSeq =
      typeof replyRaw === 'number' && Number.isInteger(replyRaw) && replyRaw > 0 ? replyRaw : null

    db.prepare(
      `insert into squad_board
         (id, session_id, seq, author_session_id, author_agent_id, author_name, kind, body, mentions, thread_id, target_agent_id, reply_to_seq, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      rootId,
      seq,
      authorSessionId,
      authorAgentId,
      authorName,
      input.kind,
      body,
      mentions ? JSON.stringify(mentions) : null,
      threadId,
      targetAgentId,
      replyToSeq,
      now,
    )

    return {
      id,
      sessionId: rootId,
      seq,
      authorSessionId,
      authorAgentId,
      authorName,
      kind: input.kind,
      body,
      ...(mentions ? { mentions } : {}),
      ...(threadId ? { threadId } : {}),
      ...(targetAgentId ? { targetAgentId } : {}),
      ...(replyToSeq === null ? {} : { replyToSeq }),
      createdAt: now,
    }
  })

/** The seq of the dispatch that opened a thread, so entries answering it can point back. */
export const dispatchSeqOfThread = (sessionId: string, threadId: string): number | null => {
  const row = chatDatabase()
    .prepare(
      `select seq from squad_board
        where session_id = ? and thread_id = ? and kind = 'dispatch'
        order by seq desc
        limit 1`,
    )
    .get(assertSessionId(sessionId), threadId) as { seq: number } | undefined

  return row ? Number(row.seq) : null
}
