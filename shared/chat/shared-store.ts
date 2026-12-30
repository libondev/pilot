import { randomUUID } from 'node:crypto'
import { chatDatabase, transaction } from './chat-db.js'
import { assertSessionId } from './chat-ids.js'
import {
  isSharedBoardOutcome,
  isSharedTaskStatus,
  type SharedBoardEntry,
  type SharedBoardKind,
  type SharedBoardOutcome,
  type SharedNote,
  type SharedTask,
  type SharedTaskCreateInput,
  type SharedTaskFileConflict,
  type SharedTaskStatus,
  type SharedTaskUpdateInput,
} from './chat.js'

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

type SharedNoteRow = {
  session_id: string
  name: string
  content: string
  author_agent_id: string | null
  author_name: string
  updated_at: string
}

type SharedBoardRow = {
  id: string
  session_id: string
  seq: number
  author_session_id: string | null
  author_agent_id: string | null
  author_name: string
  kind: SharedBoardKind
  body: string
  mentions: string | null
  thread_id: string | null
  target_agent_id: string | null
  reply_to_seq: number | null
  files: string | null
  outcome: string | null
  created_at: string
}

const parseStringList = (raw: string | null): string[] | undefined => {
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

const normalizeFiles = (files: readonly string[] | undefined): string[] | undefined => {
  const list = (files ?? [])
    .map((file) => file.trim())
    .filter((file, index, all) => Boolean(file) && all.indexOf(file) === index)

  return list.length ? list : undefined
}

const noteOf = (row: SharedNoteRow): SharedNote => ({
  sessionId: row.session_id,
  name: row.name,
  content: row.content,
  authorAgentId: row.author_agent_id,
  authorName: row.author_name,
  updatedAt: row.updated_at,
})

const boardOf = (row: SharedBoardRow): SharedBoardEntry => {
  const mentions = parseStringList(row.mentions)
  const files = parseStringList(row.files)
  const outcome = isSharedBoardOutcome(row.outcome) ? row.outcome : undefined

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
    ...(files ? { files } : {}),
    ...(outcome ? { outcome } : {}),
    createdAt: row.created_at,
  }
}

const normalizeNoteName = (name: string): string => {
  const trimmed = name.trim()

  if (!trimmed) {
    throw new Error('A shared note name is required.')
  }

  if (trimmed.length > maxNoteNameLength) {
    throw new Error(`Shared note name must be at most ${maxNoteNameLength} characters.`)
  }

  return trimmed
}

const assertContentLength = (content: string) => {
  if (content.length > maxNoteContentLength) {
    throw new Error(`Shared note content exceeds ${maxNoteContentLength} characters.`)
  }
}

export const listSharedNotes = (sessionId: string): SharedNote[] =>
  (
    chatDatabase()
      .prepare(
        `select session_id, name, content, author_agent_id, author_name, updated_at
           from shared_notes
          where session_id = ?
          order by updated_at desc, name asc`,
      )
      .all(assertSessionId(sessionId)) as SharedNoteRow[]
  ).map(noteOf)

export const readSharedNote = (sessionId: string, name: string): SharedNote | null => {
  const row = chatDatabase()
    .prepare(
      `select session_id, name, content, author_agent_id, author_name, updated_at
         from shared_notes
        where session_id = ? and name = ?`,
    )
    .get(assertSessionId(sessionId), normalizeNoteName(name)) as SharedNoteRow | undefined

  return row ? noteOf(row) : null
}

export const writeSharedNote = (
  sessionId: string,
  input: {
    name: string
    content: string
    authorAgentId?: string | null
    authorName?: string
    expectedUpdatedAt?: string
  },
): SharedNote => {
  const id = assertSessionId(sessionId)
  const name = normalizeNoteName(input.name)
  assertContentLength(input.content)
  const authorAgentId = input.authorAgentId ?? null
  const authorName = (input.authorName ?? '').trim().slice(0, 120)

  const persist = (): SharedNote => {
    const now = new Date().toISOString()

    chatDatabase()
      .prepare(
        `insert into shared_notes (session_id, name, content, author_agent_id, author_name, updated_at)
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
    const existing = readSharedNote(id, name)

    if (!existing || existing.updatedAt !== input.expectedUpdatedAt) {
      throw new Error(
        `Note "${name}" was updated by another member (${existing ? existing.updatedAt : 'deleted'}). Read the latest version before overwriting.`,
      )
    }

    return persist()
  })
}

export const appendSharedNote = (
  sessionId: string,
  input: {
    name: string
    content: string
    authorAgentId?: string | null
    authorName?: string
  },
): SharedNote =>
  transaction(() => {
    const existing = readSharedNote(sessionId, input.name)

    if (input.content === '' && existing) {
      return existing
    }

    const next = existing ? `${existing.content}\n\n${input.content}` : input.content

    return writeSharedNote(sessionId, { ...input, content: next })
  })

export const renameSharedNote = (
  sessionId: string,
  oldName: string,
  nextName: string,
): SharedNote => {
  const id = assertSessionId(sessionId)
  const from = normalizeNoteName(oldName)
  const to = normalizeNoteName(nextName)

  return transaction(() => {
    const existing = readSharedNote(id, from)

    if (!existing) {
      throw new Error(`Shared note "${from}" was not found.`)
    }

    if (from === to) {
      return existing
    }

    if (readSharedNote(id, to)) {
      throw new Error(`Shared note "${to}" already exists.`)
    }

    chatDatabase()
      .prepare('update shared_notes set name = ? where session_id = ? and name = ?')
      .run(to, id, from)

    return { ...existing, name: to }
  })
}

export const deleteSharedNote = (sessionId: string, name: string): boolean => {
  const result = chatDatabase()
    .prepare('delete from shared_notes where session_id = ? and name = ?')
    .run(assertSessionId(sessionId), normalizeNoteName(name))

  return Number(result.changes) > 0
}

export const listSharedBoard = (
  sessionId: string,
  fromSeq = 1,
  limit = defaultBoardLimit,
): SharedBoardEntry[] => {
  const safeFrom = Number.isFinite(fromSeq) ? Math.max(1, Math.floor(fromSeq)) : 1
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.min(500, Math.floor(limit)))
    : defaultBoardLimit

  return (
    chatDatabase()
      .prepare(
        `select id, session_id, seq, author_session_id, author_agent_id, author_name, kind, body, mentions, thread_id, target_agent_id, reply_to_seq, files, outcome, created_at
           from shared_board
          where session_id = ? and seq >= ?
          order by seq asc
          limit ?`,
      )
      .all(assertSessionId(sessionId), safeFrom, safeLimit) as SharedBoardRow[]
  ).map(boardOf)
}

/** Reads the most recent board entries and returns them in ascending seq order. */
export const listLatestSharedBoard = (
  sessionId: string,
  limit = defaultBoardLimit,
): SharedBoardEntry[] => {
  const safeLimit = Number.isFinite(limit)
    ? Math.max(1, Math.min(500, Math.floor(limit)))
    : defaultBoardLimit

  return (
    chatDatabase()
      .prepare(
        `select id, session_id, seq, author_session_id, author_agent_id, author_name, kind, body, mentions, thread_id, target_agent_id, reply_to_seq, files, outcome, created_at
           from shared_board
          where session_id = ?
          order by seq desc
          limit ?`,
      )
      .all(assertSessionId(sessionId), safeLimit) as SharedBoardRow[]
  )
    .reverse()
    .map(boardOf)
}

export const postSharedBoard = (
  sessionId: string,
  input: {
    authorSessionId?: string | null
    authorAgentId?: string | null
    authorName?: string
    kind: SharedBoardKind
    body: string
    mentions?: readonly string[]
    threadId?: string | null
    targetAgentId?: string | null
    replyToSeq?: number | null
    files?: readonly string[]
    outcome?: SharedBoardOutcome
  },
): SharedBoardEntry =>
  transaction(() => {
    const db = chatDatabase()
    const rootId = assertSessionId(sessionId)
    const id = randomUUID()
    const now = new Date().toISOString()
    const { body } = normalizeBoardBody(input.body)

    if (!body) {
      throw new Error('A shared board message cannot be empty.')
    }

    const row = db
      .prepare(
        'select coalesce(max(seq), 0) + 1 as next_seq from shared_board where session_id = ?',
      )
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
    const files = normalizeFiles(input.files)
    const outcome = isSharedBoardOutcome(input.outcome) ? input.outcome : undefined

    db.prepare(
      `insert into shared_board
         (id, session_id, seq, author_session_id, author_agent_id, author_name, kind, body, mentions, thread_id, target_agent_id, reply_to_seq, files, outcome, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      files ? JSON.stringify(files) : null,
      outcome ?? null,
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
      ...(files ? { files } : {}),
      ...(outcome ? { outcome } : {}),
      createdAt: now,
    }
  })

/** The seq of the dispatch that opened a thread, so entries answering it can point back. */
export const dispatchSeqOfThread = (sessionId: string, threadId: string): number | null => {
  const row = chatDatabase()
    .prepare(
      `select seq from shared_board
        where session_id = ? and thread_id = ? and kind = 'dispatch'
        order by seq desc
        limit 1`,
    )
    .get(assertSessionId(sessionId), threadId) as { seq: number } | undefined

  return row ? Number(row.seq) : null
}

const maxTaskTitleLength = 200
const maxTaskTextLength = 2_000
const maxTaskOwnerLength = 120

type SharedTaskRow = {
  session_id: string
  id: number
  title: string
  description: string
  status: string
  owner: string | null
  depends_on: string | null
  files: string | null
  note: string
  created_at: string
  updated_at: string
}

const normalizeTaskPath = (raw: string): string =>
  raw.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')

const pathsOverlap = (left: string, right: string): boolean =>
  left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)

const normalizeTaskFiles = (files: readonly string[] | undefined): string[] | undefined => {
  const seen = new Set<string>()
  const list: string[] = []

  for (const raw of files ?? []) {
    const cleaned = normalizeTaskPath(raw)

    if (!cleaned || seen.has(cleaned)) {
      continue
    }

    seen.add(cleaned)
    list.push(cleaned)
  }

  return list.length ? list : undefined
}

const normalizeTaskOwner = (raw: string | null | undefined): string | null => {
  if (typeof raw !== 'string') {
    return null
  }

  const trimmed = raw.trim().replace(/^@/, '').slice(0, maxTaskOwnerLength)

  return trimmed || null
}

const normalizeTaskDeps = (deps: readonly number[] | undefined): number[] | undefined => {
  const seen = new Set<number>()
  const list: number[] = []

  for (const entry of deps ?? []) {
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry <= 0 || seen.has(entry)) {
      continue
    }

    seen.add(entry)
    list.push(entry)
  }

  return list.length ? list : undefined
}

const parseNumberList = (raw: string | null): number[] | undefined => {
  if (!raw) {
    return undefined
  }

  try {
    const parsed: unknown = JSON.parse(raw)

    if (!Array.isArray(parsed)) {
      return undefined
    }

    return normalizeTaskDeps(parsed)
  } catch {
    return undefined
  }
}

const taskOf = (row: SharedTaskRow): SharedTask => {
  const status: SharedTaskStatus = isSharedTaskStatus(row.status) ? row.status : 'pending'
  const dependsOn = parseNumberList(row.depends_on)
  const files = normalizeTaskFiles(parseStringList(row.files))

  return {
    id: Number(row.id),
    sessionId: row.session_id,
    title: row.title,
    ...(row.description ? { description: row.description } : {}),
    status,
    ...(row.owner ? { owner: row.owner } : {}),
    ...(dependsOn ? { dependsOn } : {}),
    ...(files ? { files } : {}),
    ...(row.note ? { note: row.note } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/** Finds active (non-`done`) tasks whose scoped file paths overlap with the target task. */
export const findTaskFileConflicts = (
  tasks: readonly SharedTask[],
  target: { id?: number; files?: readonly string[]; status?: SharedTaskStatus },
): SharedTaskFileConflict[] => {
  if (target.status === 'done') {
    return []
  }

  const targetFiles = normalizeTaskFiles(target.files)

  if (!targetFiles) {
    return []
  }

  const conflicts: SharedTaskFileConflict[] = []

  for (const other of tasks) {
    if (other.id === target.id || other.status === 'done' || !other.files?.length) {
      continue
    }

    const overlapping = new Set<string>()

    for (const file of targetFiles) {
      for (const otherFile of other.files) {
        if (pathsOverlap(file, otherFile)) {
          overlapping.add(file)
        }
      }
    }

    if (overlapping.size) {
      conflicts.push({
        taskId: other.id,
        title: other.title,
        ...(other.owner ? { owner: other.owner } : {}),
        files: [...overlapping],
      })
    }
  }

  return conflicts
}

const hasDependencyCycle = (
  tasks: readonly SharedTask[],
  taskId: number,
  initialDeps: readonly number[],
): boolean => {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const visiting = new Set<number>()
  const stack = [...initialDeps]

  while (stack.length) {
    const current = stack.pop()!

    if (current === taskId) {
      return true
    }

    if (visiting.has(current)) {
      continue
    }

    visiting.add(current)

    for (const dep of byId.get(current)?.dependsOn ?? []) {
      stack.push(dep)
    }
  }

  return false
}

export const listSharedTasks = (sessionId: string): SharedTask[] =>
  (
    chatDatabase()
      .prepare(
        `select session_id, id, title, description, status, owner, depends_on, files, note, created_at, updated_at
           from shared_tasks
          where session_id = ?
          order by id asc`,
      )
      .all(assertSessionId(sessionId)) as SharedTaskRow[]
  ).map(taskOf)

const unfinishedDepsOf = (
  tasks: readonly SharedTask[],
  dependsOn: readonly number[] | undefined,
): number[] => {
  if (!dependsOn?.length) {
    return []
  }

  const byId = new Map(tasks.map((task) => [task.id, task]))

  return dependsOn.filter((depId) => byId.get(depId)?.status !== 'done')
}

export const createSharedTask = (
  sessionId: string,
  input: SharedTaskCreateInput,
): { task: SharedTask; conflicts: SharedTaskFileConflict[]; unfinishedDeps: number[] } =>
  transaction(() => {
    const db = chatDatabase()
    const rootId = assertSessionId(sessionId)
    const title = input.title.trim().slice(0, maxTaskTitleLength)

    if (!title) {
      throw new Error('A shared task title is required.')
    }

    const description = (input.description ?? '').trim().slice(0, maxTaskTextLength)
    const note = (input.note ?? '').trim().slice(0, maxTaskTextLength)
    const status: SharedTaskStatus = input.status ?? 'pending'
    const owner = normalizeTaskOwner(input.owner)
    const files = normalizeTaskFiles(input.files)
    const dependsOn = normalizeTaskDeps(input.dependsOn)
    const existing = listSharedTasks(rootId)
    const existingIds = new Set(existing.map((task) => task.id))

    if (dependsOn) {
      const missing = dependsOn.filter((depId) => !existingIds.has(depId))

      if (missing.length) {
        throw new Error(
          `Unknown dependency task id(s): ${missing.map((id) => `#${id}`).join(', ')}.`,
        )
      }
    }

    const nextRow = db
      .prepare('select coalesce(max(id), 0) + 1 as next_id from shared_tasks where session_id = ?')
      .get(rootId) as { next_id: number }
    const id = Number(nextRow.next_id)
    const now = new Date().toISOString()

    db.prepare(
      `insert into shared_tasks
         (session_id, id, title, description, status, owner, depends_on, files, note, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      rootId,
      id,
      title,
      description,
      status,
      owner,
      dependsOn ? JSON.stringify(dependsOn) : null,
      files ? JSON.stringify(files) : null,
      note,
      now,
      now,
    )

    const task: SharedTask = {
      id,
      sessionId: rootId,
      title,
      ...(description ? { description } : {}),
      status,
      ...(owner ? { owner } : {}),
      ...(dependsOn ? { dependsOn } : {}),
      ...(files ? { files } : {}),
      ...(note ? { note } : {}),
      createdAt: now,
      updatedAt: now,
    }
    const conflicts = findTaskFileConflicts(existing, task)
    const unfinishedDeps = unfinishedDepsOf(existing, dependsOn)

    return { task, conflicts, unfinishedDeps }
  })

export const updateSharedTask = (
  sessionId: string,
  id: number,
  patch: SharedTaskUpdateInput,
): {
  task: SharedTask
  conflicts: SharedTaskFileConflict[]
  newlyUnblocked: SharedTask[]
  unfinishedDeps: number[]
} =>
  transaction(() => {
    const db = chatDatabase()
    const rootId = assertSessionId(sessionId)
    const all = listSharedTasks(rootId)
    const current = all.find((task) => task.id === id)

    if (!current) {
      throw new Error(`Shared task #${id} was not found.`)
    }

    const title =
      patch.title !== undefined ? patch.title.trim().slice(0, maxTaskTitleLength) : current.title

    if (!title) {
      throw new Error('A shared task title cannot be empty.')
    }

    const description =
      patch.description !== undefined
        ? patch.description.trim().slice(0, maxTaskTextLength)
        : (current.description ?? '')
    const note =
      patch.note !== undefined
        ? patch.note.trim().slice(0, maxTaskTextLength)
        : (current.note ?? '')
    const status: SharedTaskStatus = patch.status ?? current.status
    const owner =
      patch.owner !== undefined ? normalizeTaskOwner(patch.owner) : (current.owner ?? null)
    const files = patch.files !== undefined ? normalizeTaskFiles(patch.files) : current.files
    const dependsOn =
      patch.dependsOn !== undefined ? normalizeTaskDeps(patch.dependsOn) : current.dependsOn

    if (dependsOn) {
      if (dependsOn.includes(id)) {
        throw new Error(`Task #${id} cannot depend on itself.`)
      }

      const existingIds = new Set(all.map((task) => task.id))
      const missing = dependsOn.filter((depId) => !existingIds.has(depId))

      if (missing.length) {
        throw new Error(
          `Unknown dependency task id(s): ${missing.map((depId) => `#${depId}`).join(', ')}.`,
        )
      }

      if (hasDependencyCycle(all, id, dependsOn)) {
        throw new Error(`Updating dependencies on task #${id} would create a dependency cycle.`)
      }
    }

    const now = new Date().toISOString()

    db.prepare(
      `update shared_tasks
          set title = ?, description = ?, status = ?, owner = ?, depends_on = ?, files = ?, note = ?, updated_at = ?
        where session_id = ? and id = ?`,
    ).run(
      title,
      description,
      status,
      owner,
      dependsOn ? JSON.stringify(dependsOn) : null,
      files ? JSON.stringify(files) : null,
      note,
      now,
      rootId,
      id,
    )

    const updated: SharedTask = {
      id,
      sessionId: rootId,
      title,
      ...(description ? { description } : {}),
      status,
      ...(owner ? { owner } : {}),
      ...(dependsOn ? { dependsOn } : {}),
      ...(files ? { files } : {}),
      ...(note ? { note } : {}),
      createdAt: current.createdAt,
      updatedAt: now,
    }
    const nextAll = all.map((entry) => (entry.id === id ? updated : entry))
    const conflicts = findTaskFileConflicts(nextAll, updated)
    const unfinishedDeps = unfinishedDepsOf(nextAll, dependsOn)
    const newlyUnblocked =
      current.status !== 'done' && status === 'done'
        ? nextAll.filter(
            (entry) =>
              entry.id !== id &&
              entry.status !== 'done' &&
              Boolean(entry.dependsOn?.includes(id)) &&
              unfinishedDepsOf(nextAll, entry.dependsOn).length === 0,
          )
        : []

    return { task: updated, conflicts, newlyUnblocked, unfinishedDeps }
  })

export const deleteSharedTask = (sessionId: string, id: number): boolean =>
  transaction(() => {
    const db = chatDatabase()
    const rootId = assertSessionId(sessionId)
    const deleted = db
      .prepare('delete from shared_tasks where session_id = ? and id = ?')
      .run(rootId, id)

    if (Number(deleted.changes) === 0) {
      return false
    }

    const remaining = listSharedTasks(rootId)
    const updateDeps = db.prepare(
      'update shared_tasks set depends_on = ? where session_id = ? and id = ?',
    )

    for (const task of remaining) {
      if (!task.dependsOn?.includes(id)) {
        continue
      }

      const nextDeps = task.dependsOn.filter((depId) => depId !== id)
      updateDeps.run(nextDeps.length ? JSON.stringify(nextDeps) : null, rootId, task.id)
    }

    return true
  })
