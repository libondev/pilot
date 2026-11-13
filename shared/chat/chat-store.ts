import type {
  ChatContainer,
  ChatContainerKind,
  ChatContextCompaction,
  ChatDraft,
  ChatImage,
  ChatMessage,
  ChatModelRef,
  ChatPart,
  ChatPicture,
  ChatRole,
  ChatRunStatus,
  ChatSession,
  ChatSessionSummary,
  ChatThinkingLevel,
  ChatTodo,
  ChatUsage,
  WorkspaceRoot,
} from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { AppError, errorPayload } from '../core/app-error.js'
import { chatDatabase, messagesColumns, sessionsColumns, transaction } from './chat-db.js'
import { titleFromPrompt } from './chat-title.js'
import {
  chatSessionIdPattern,
  defaultChatContainerId,
  defaultChatThinkingLevel,
  isChatThinkingLevel,
  parseChatParts,
  parseChatTodos,
  parseChatUsageContext,
  parseChatUsageTotals,
  partRefOf,
} from './chat.js'
import { dropCheckpointsFrom } from './checkpoints.js'
import { forgetDraftImages, pruneDraftImages } from './draft-images.js'
import { parseWorkspaceRoots, readWorkspaceRoots } from './workspace-file.js'

// Every row maps back to the same `ChatSession` shape the renderer already understands, so the IPC
// contract did not change when the storage did.

/** A stored summary. `running` and `waiting` are memory state, added by the main process on the way out. */
export type ChatSessionRecord = Omit<ChatSessionSummary, 'running' | 'waiting'>

type SessionRow = {
  id: string
  container_id: string
  title: string
  created_at: string
  updated_at: string
  provider_id: string
  model_id: string
  effort: string
  todos: string | null
  context_summary: string | null
  context_compacted_seq: number | null
  context_compacted_at: string | null
  context_estimated_tokens: number | null
}

type SummaryRow = {
  id: string
  container_id: string
  title: string
  created_at: string
  updated_at: string
  provider_id: string
  model_id: string
  archived_at: string | null
  run_status: string | null
  unread: number
}

type DraftRow = {
  id: string
  container_id: string
  html: string
  created_at: string
  updated_at: string
}

type ContainerRow = {
  id: string
  kind: string
  name: string
  roots: string
  file: string | null
  icon: string | null
  created_at: string
}

type MessageRow = {
  id: string
  seq: number
  role: string
  provider_id: string | null
  model_id: string | null
  parts: string | null
  created_at: string
  error: string | null
  interrupted: number
  stopped: number
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  total_tokens: number | null
  context_breakdown: string | null
  usage_totals: string | null
  duration_ms: number | null
  decode_ms: number | null
}

type RunRow = {
  id: string
  session_id: string
  message_id: string
}

const assertSessionId = (id: string) => {
  if (!chatSessionIdPattern.test(id)) {
    throw new AppError('chat.sessionIdInvalid')
  }

  return id
}

const assertContainerId = (id: string) => {
  if (!chatSessionIdPattern.test(id)) {
    throw new AppError('chat.containerInvalid')
  }

  return id
}

const roleOf = (value: string): ChatRole => (value === 'user' ? 'user' : 'assistant')

// The column's check constraint is the only writer, so an unexpected value means a hand-edited file
const effortOf = (value: string): ChatThinkingLevel =>
  isChatThinkingLevel(value) ? value : defaultChatThinkingLevel

const usageOf = (row: MessageRow): ChatUsage | undefined => {
  const stored = [
    row.input_tokens,
    row.output_tokens,
    row.cache_read_tokens,
    row.cache_write_tokens,
    row.total_tokens,
  ]

  if (stored.every((value) => value === null)) {
    return undefined
  }

  const context = parseChatUsageContext(row.context_breakdown)
  const totals = parseChatUsageTotals(row.usage_totals)

  return {
    input: row.input_tokens ?? 0,
    output: row.output_tokens ?? 0,
    cacheRead: row.cache_read_tokens ?? 0,
    cacheWrite: row.cache_write_tokens ?? 0,
    totalTokens: row.total_tokens ?? 0,
    ...(context ? { context } : {}),
    ...(totals ? { totals } : {}),
  }
}

// The plain text of a message, joined from its text parts — the only place the text is stored
const textContentOf = (parts: ChatPart[]) =>
  parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')

/**
 * The parts of a message as its row stores them: a picture's bytes move to `message_images` and the
 * JSON keeps the reference. `replace` drops the rows the message no longer has, which is what an edit
 * needs; a snapshot only adds what is new, so a picture is written once per run rather than per tick.
 */
const storeParts = (
  db: DatabaseSync,
  messageId: string,
  parts: readonly ChatPart[],
  mode: 'merge' | 'replace',
): string | null => {
  if (mode === 'replace') {
    db.prepare('delete from message_images where message_id = ?').run(messageId)
  }

  const known = db.prepare('select 1 from message_images where message_id = ? and part_id = ?')
  const insert = db.prepare(
    'insert into message_images (message_id, part_id, mime_type, bytes) values (?, ?, ?, ?)',
  )

  for (const part of parts) {
    // A prompt's own picture, a reply's, or the ones a tool returned
    const pictures: readonly ChatPicture[] =
      part.type === 'tool'
        ? (part.images ?? [])
        : part.type === 'image' || part.type === 'output-image'
          ? [part]
          : []

    for (const picture of pictures) {
      if (picture.data === undefined || known.get(messageId, picture.id)) {
        continue
      }

      insert.run(messageId, picture.id, picture.mimeType, Buffer.from(picture.data, 'base64'))
    }
  }

  const refs = parts.map(partRefOf)

  return refs.length ? JSON.stringify(refs) : null
}

const messageOf = (row: MessageRow): ChatMessage => {
  const usage = usageOf(row)
  const parts = parseChatParts(row.parts)
  // A stopped run is not a failure. Rows from before the mark existed carry `chat.aborted` as their
  // error, so that code is read as the mark rather than dropped
  const stopped =
    Boolean(row.stopped) || Boolean(row.error && errorPayload(row.error)?.code === 'chat.aborted')
  const error = row.error && !stopped ? row.error : undefined

  return {
    id: row.id,
    seq: row.seq,
    role: roleOf(row.role),
    content: textContentOf(parts ?? []),
    createdAt: row.created_at,
    ...(parts?.length ? { parts } : {}),
    ...(error ? { error } : {}),
    ...(row.interrupted ? { interrupted: true } : {}),
    ...(stopped ? { stopped: true } : {}),
    ...(usage ? { usage } : {}),
    ...(row.provider_id && row.model_id
      ? { model: { providerId: row.provider_id, modelId: row.model_id } }
      : {}),
    ...(typeof row.duration_ms === 'number' ? { durationMs: row.duration_ms } : {}),
    ...(typeof row.decode_ms === 'number' ? { decodeMs: row.decode_ms } : {}),
  }
}

// A row with no parts and no note has nothing to render: a run stopped before its first token used
// to leave one behind
const isBlank = (message: ChatMessage) =>
  !message.parts?.length && !message.error && !message.interrupted && !message.stopped

const runStatusOf = (value: string | null): ChatRunStatus | null => {
  if (value === 'done' || value === 'error' || value === 'interrupted') {
    return value
  }

  return null
}

const summaryOf = (row: SummaryRow): ChatSessionRecord => ({
  id: row.id,
  containerId: row.container_id,
  title: row.title,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  model: { providerId: row.provider_id, modelId: row.model_id },
  archived: row.archived_at !== null,
  runStatus: runStatusOf(row.run_status),
  unread: row.unread === 1,
})

const kindOf = (value: string): ChatContainerKind => {
  if (value === 'folder' || value === 'workspace' || value === 'agent') {
    return value
  }

  return 'default'
}

const rootsOf = (value: string): WorkspaceRoot[] => {
  try {
    return parseWorkspaceRoots(JSON.parse(value))
  } catch {
    return []
  }
}

// A missing root only costs the workspace its path: the messages are in the database, so the
// conversations stay readable and are only marked as detached from the disk.
const availableOf = ({ kind, roots }: { kind: ChatContainerKind; roots: WorkspaceRoot[] }) =>
  kind === 'default' || kind === 'agent' || roots.some((root) => existsSync(root.path))

const containerOf = (row: ContainerRow): ChatContainer => {
  const kind = kindOf(row.kind)
  const stored = rootsOf(row.roots)
  // The workspace file is the source of truth, so a `folders` edit after the import is picked up on
  // the next read. Unreadable files fall back to what was stored when they were last readable.
  const fresh = kind === 'workspace' && row.file ? readWorkspaceRoots(row.file) : null
  const roots = fresh ?? stored

  return {
    id: row.id,
    kind,
    name: row.name,
    roots,
    file: row.file,
    icon: row.icon,
    createdAt: row.created_at,
    available: availableOf({ kind, roots }),
  }
}

const containerColumns = 'id, kind, name, roots, file, icon, created_at'

/**
 * A workspace can be removed between the moment a draft is opened and the moment it is sent. The
 * row would then name a container nothing lists, and the conversation would vanish from the tree.
 */
const liveContainerId = (db: DatabaseSync, id: string) =>
  id === defaultChatContainerId || db.prepare('select 1 from containers where id = ?').get(id)
    ? id
    : defaultChatContainerId

export const listChatContainers = (): ChatContainer[] =>
  (
    chatDatabase()
      .prepare(`select ${containerColumns} from containers order by kind = 'default' desc, name`)
      .all() as ContainerRow[]
  ).map(containerOf)

export type NewChatContainer = {
  kind: Exclude<ChatContainerKind, 'default'>
  name: string
  roots: WorkspaceRoot[]
  file: string | null
  icon?: string | null
}

/**
 * A folder or workspace file is identified by its path, so opening the same one twice returns the
 * container that already exists instead of a second one holding half the conversations.
 */
export const addChatContainer = (input: NewChatContainer): ChatContainer => {
  const db = chatDatabase()
  const roots = JSON.stringify(input.roots)
  const existing =
    input.kind === 'folder'
      ? (db
          .prepare(`select ${containerColumns} from containers where kind = 'folder' and roots = ?`)
          .get(roots) as ContainerRow | undefined)
      : input.file
        ? (db
            .prepare(`select ${containerColumns} from containers where file = ?`)
            .get(input.file) as ContainerRow | undefined)
        : undefined

  if (existing) {
    return containerOf(existing)
  }

  const id = randomUUID()
  const now = new Date().toISOString()

  db.prepare(
    `insert into containers (id, kind, name, roots, file, icon, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.kind, input.name, roots, input.file, input.icon ?? null, now, now)

  return containerOf({
    id,
    kind: input.kind,
    name: input.name,
    roots,
    file: input.file,
    icon: input.icon ?? null,
    created_at: now,
  })
}

/** Removes the container, not its history: the conversations move to the built-in one. */
export const removeChatContainer = (id: string) =>
  transaction(() => {
    const db = chatDatabase()
    const containerId = assertContainerId(id)

    if (containerId === defaultChatContainerId) {
      return
    }

    db.prepare('update sessions set container_id = ? where container_id = ?').run(
      defaultChatContainerId,
      containerId,
    )
    db.prepare('update drafts set container_id = ? where container_id = ?').run(
      defaultChatContainerId,
      containerId,
    )
    db.prepare(`delete from containers where id = ? and kind <> 'default'`).run(containerId)
  })

/**
 * Renames the container. The built-in default one is shown under a localized name rather than its
 * stored one, so it is left as it is for the same reason it cannot be removed.
 */
export const renameChatContainer = (id: string, name: string): ChatContainer => {
  const db = chatDatabase()
  const containerId = assertContainerId(id)
  const read = () => {
    const row = db
      .prepare(`select ${containerColumns} from containers where id = ?`)
      .get(containerId) as ContainerRow | undefined

    if (!row) {
      throw new AppError('chat.containerMissing')
    }

    return containerOf(row)
  }

  if (containerId !== defaultChatContainerId) {
    db.prepare('update containers set name = ?, updated_at = ? where id = ?').run(
      name,
      new Date().toISOString(),
      containerId,
    )
  }

  return read()
}

const draftOf = (row: DraftRow | undefined): ChatDraft | undefined => {
  if (!row) {
    return undefined
  }

  return {
    id: row.id,
    containerId: row.container_id ?? defaultChatContainerId,
    html: row.html,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

type NewMessage = {
  id: string
  sessionId: string
  role: ChatRole
  /** The plain text of the message, stored as its first text part. */
  text: string
  createdAt: string
  parts?: ChatPart[]
  error?: string
  usage?: ChatUsage
  model?: ChatModelRef
  durationMs?: number
  decodeMs?: number
  interrupted?: boolean
  /** False for the reply a run is still writing; finished by `finishRun`, by default. */
  finished?: boolean
}

// `seq` is assigned inside the statement so two writers cannot read the same maximum and then both
// insert it: the insert is atomic and the unique index fails the loser.
const insertMessage = (db: DatabaseSync, message: NewMessage) => {
  const parts = [
    ...(message.text ? [{ id: randomUUID(), type: 'text' as const, text: message.text }] : []),
    ...(message.parts ?? []),
  ]

  db.prepare(
    `insert into messages (${messagesColumns})
     values (?, ?, (select coalesce(max(seq), 0) + 1 from messages where session_id = ?),
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    message.id,
    message.sessionId,
    message.sessionId,
    message.role,
    message.model?.providerId ?? null,
    message.model?.modelId ?? null,
    storeParts(db, message.id, parts, 'merge'),
    message.createdAt,
    message.error ?? null,
    message.interrupted ? 1 : 0,
    0,
    message.usage?.input ?? null,
    message.usage?.output ?? null,
    message.usage?.cacheRead ?? null,
    message.usage?.cacheWrite ?? null,
    message.usage?.totalTokens ?? null,
    message.usage?.context ? JSON.stringify(message.usage.context) : null,
    message.usage?.totals ? JSON.stringify(message.usage.totals) : null,
    message.durationMs ?? null,
    message.decodeMs ?? null,
    message.finished === false ? 0 : 1,
  )
}

/**
 * A compaction point is either complete or absent. A half-written one — an interrupted transaction
 * is not the only way to get one, a hand-edited database is another — is treated as absent, so the
 * conversation replays its full history instead of sending a summary of nothing.
 */
const compactionOf = (row: SessionRow): ChatContextCompaction | undefined => {
  const { context_summary: summary, context_compacted_seq: seq, context_compacted_at: at } = row
  const estimated = row.context_estimated_tokens

  if (!summary || seq === null || !at || estimated === null) {
    return undefined
  }

  return { summary, compactedSeq: seq, compactedAt: at, estimatedTokens: estimated }
}

/**
 * One conversation, as the model would replay it. `unfinished` is the run engine's own door: the
 * reply being written sits in the table from the first token, and no other reader may see a bubble
 * the user is still watching arrive.
 */
export const readChatSession = (
  id: string,
  options: { unfinished?: boolean } = {},
): ChatSession | undefined => {
  const db = chatDatabase()
  const row = db
    .prepare(
      `select id, container_id, title, created_at, updated_at, provider_id, model_id, effort,
              todos, context_summary, context_compacted_seq, context_compacted_at,
              context_estimated_tokens
         from sessions where id = ?`,
    )
    .get(assertSessionId(id)) as SessionRow | undefined

  if (!row) {
    return undefined
  }

  const messages = db
    .prepare(
      `select id, seq, role, provider_id, model_id, parts, created_at, error, interrupted, stopped,
              input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              total_tokens, context_breakdown, usage_totals, duration_ms, decode_ms
         from messages where session_id = ? and (finished = 1 or ? = 1) order by seq`,
    )
    .all(id, options.unfinished === true ? 1 : 0) as MessageRow[]
  const compaction = compactionOf(row)

  return {
    id: row.id,
    containerId: row.container_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    model: { providerId: row.provider_id, modelId: row.model_id },
    effort: effortOf(row.effort),
    messages: messages.map(messageOf).filter((message) => !isBlank(message)),
    todos: parseChatTodos(row.todos),
    ...(compaction ? { compaction } : {}),
  }
}

/** The reply row a run writes into; its parts exist before the run ends, which is what a live window reads. */
export const replyMessageIdOf = (runId: string): string | undefined => {
  const row = chatDatabase().prepare('select message_id from runs where id = ?').get(runId) as
    | { message_id: string }
    | undefined

  return row?.message_id
}

/** How a picture reaches the screen and how the replay reads one back. */
export const readMessageImage = (messageId: string, partId: string): ChatImage | undefined => {
  const row = chatDatabase()
    .prepare('select mime_type, bytes from message_images where message_id = ? and part_id = ?')
    .get(messageId, partId) as { mime_type: string; bytes: Uint8Array } | undefined

  return row ? { mimeType: row.mime_type, data: Buffer.from(row.bytes).toString('base64') } : undefined
}

/**
 * The bytes of one of a message's pictures. A part read back from a row names the picture; the one
 * the run is still holding carries it, so no read is needed for a picture that never reached disk yet.
 */
export const readPartImage = (messageId: string, part: ChatPicture): ChatImage | undefined =>
  part.data === undefined
    ? readMessageImage(messageId, part.id)
    : { data: part.data, mimeType: part.mimeType }

// Ordered by creation, not by activity: a conversation keeps its place when it is answered, which is
// what makes a long list stay navigable.
// Archived conversations stay in the list, flagged: the sidebar filters them rather than dropping
// them, because the renderer needs them to offer a way back. Drafts are not listed: a New chat is
// reached through its workspace, and its row holds only the unsent text.
export const listChatSessions = (): ChatSessionRecord[] => {
  const rows = chatDatabase()
    .prepare(
      `select id, container_id, title, created_at, updated_at, archived_at, provider_id, model_id,
              run_status, unread
         from sessions
       order by created_at desc`,
    )
    .all() as SummaryRow[]

  return rows.map(summaryOf)
}

/**
 * Records that the user has seen the conversation's latest reply. The guard keeps opening a
 * conversation that is already read from committing, which is the common case.
 */
export const markSessionRead = (id: string) =>
  chatDatabase()
    .prepare('update sessions set unread = 0 where id = ? and unread <> 0')
    .run(assertSessionId(id))

/** Hides a conversation from the list without touching its messages, or brings it back. */
export const archiveChatSession = (id: string, archived: boolean) => {
  chatDatabase()
    .prepare('update sessions set archived_at = ? where id = ?')
    .run(archived ? new Date().toISOString() : null, assertSessionId(id))
}

/** Swaps the model without touching `updated_at`: only a message makes a conversation newer. */
export const updateSessionModel = (id: string, model: ChatModelRef) => {
  chatDatabase()
    .prepare('update sessions set model_id = ?, provider_id = ? where id = ?')
    .run(model.modelId, model.providerId, assertSessionId(id))
}

/** Same rule as the model: the next request uses it, the conversation does not become newer. */
export const updateSessionEffort = (id: string, effort: ChatThinkingLevel) => {
  chatDatabase()
    .prepare('update sessions set effort = ? where id = ?')
    .run(effort, assertSessionId(id))
}

/**
 * The todoList tool's plan, replaced whole on every call. Like the model and the effort, it is not a
 * message: writing it leaves the conversation's place in the list alone.
 */
export const updateSessionTodos = (id: string, todos: readonly ChatTodo[]) => {
  chatDatabase()
    .prepare('update sessions set todos = ? where id = ?')
    .run(todos.length ? JSON.stringify(todos) : null, assertSessionId(id))
}

/**
 * The prompt this conversation was started with. Null for one that never ran, which is what lets the
 * next run build and store it; every later turn reads it back instead of rebuilding.
 */
export const readSessionSystemPrompt = (id: string): string | null => {
  const row = chatDatabase()
    .prepare('select system_prompt from sessions where id = ?')
    .get(assertSessionId(id)) as { system_prompt: string | null } | undefined

  return row?.system_prompt ?? null
}

/** Which build wrote the frozen prompt. Null on a conversation from before the stamp was tracked. */
export const readSessionPromptStamp = (id: string): string | null => {
  const row = chatDatabase()
    .prepare('select prompt_stamp from sessions where id = ?')
    .get(assertSessionId(id)) as { prompt_stamp: string | null } | undefined

  return row?.prompt_stamp ?? null
}

/**
 * Drops the frozen prompt and tool list so the next run rebuilds both from the settings of that
 * moment. Only legal while the conversation has no run in flight.
 */
export const clearSessionFrozenContext = (id: string) => {
  chatDatabase()
    .prepare(
      'update sessions set system_prompt = null, tool_names = null, prompt_stamp = null where id = ?',
    )
    .run(assertSessionId(id))
}

/**
 * Drops the frozen prompt of every conversation in a container. The tool list is kept: it does not
 * depend on the folder, only the prompt does.
 */
export const clearContainerFrozenContext = (containerId: string) =>
  chatDatabase()
    .prepare('update sessions set system_prompt = null, prompt_stamp = null where container_id = ?')
    .run(containerId)

/** Stored together with the stamp in one statement, so a half-written row cannot look current. */
export const updateSessionSystemPrompt = (id: string, prompt: string, stamp: string) => {
  chatDatabase()
    .prepare('update sessions set system_prompt = ?, prompt_stamp = ? where id = ?')
    .run(prompt, stamp, assertSessionId(id))
}

/**
 * The tool declarations this conversation was started with, in order. Null for one that never ran,
 * which is what lets the next run decide them; every later turn replays the same list so the request
 * prefix never changes. A conversation that only ever wrote something unreadable reads as null too.
 */
export const readSessionToolNames = (id: string): string[] | null => {
  const row = chatDatabase()
    .prepare('select tool_names from sessions where id = ?')
    .get(assertSessionId(id)) as { tool_names: string | null } | undefined

  if (!row?.tool_names) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(row.tool_names)

    return Array.isArray(parsed)
      ? parsed.filter((name): name is string => typeof name === 'string')
      : null
  } catch {
    return null
  }
}

export const updateSessionToolNames = (id: string, names: readonly string[]) => {
  chatDatabase()
    .prepare('update sessions set tool_names = ? where id = ?')
    .run(JSON.stringify(names), assertSessionId(id))
}

/**
 * Replaces the compaction point in one statement. The guard makes it forward-only: two compacting
 * callers that both read the old point cannot leave the newer summary with the older one's seq, and
 * a reply that lands meanwhile is still above the new point. Returns whether the row was written.
 */
export const updateSessionCompaction = (id: string, compaction: ChatContextCompaction): boolean => {
  const result = chatDatabase()
    .prepare(
      `update sessions
          set context_summary = ?, context_compacted_seq = ?, context_compacted_at = ?,
              context_estimated_tokens = ?
        where id = ? and (context_compacted_seq is null or context_compacted_seq < ?)`,
    )
    .run(
      compaction.summary,
      compaction.compactedSeq,
      compaction.compactedAt,
      compaction.estimatedTokens,
      assertSessionId(id),
      compaction.compactedSeq,
    )

  return Number(result.changes) > 0
}

/** A rename is not a message either: the conversation keeps its place in the list. */
export const renameChatSession = (id: string, title: string): ChatSession => {
  const session = readChatSession(id)

  if (!session) {
    throw new AppError('chat.notFound')
  }

  chatDatabase().prepare('update sessions set title = ? where id = ?').run(title, session.id)

  return { ...session, title }
}

export const deleteChatSession = (id: string) => {
  const db = chatDatabase()
  const sessionId = assertSessionId(id)

  // Unsent text has no foreign key to the session, so it has to go explicitly; messages, runs and
  // chunks follow through `on delete cascade`.
  db.prepare('delete from drafts where id = ?').run(sessionId)
  db.prepare('delete from sessions where id = ?').run(sessionId)
  // The pictures of that unsent text are files, which no foreign key reaches
  forgetDraftImages(sessionId)
}

const draftColumns = 'id, container_id, html, created_at, updated_at'

export const readChatDraft = (id: string): ChatDraft | undefined =>
  draftOf(
    chatDatabase()
      .prepare(`select ${draftColumns} from drafts where id = ?`)
      .get(assertSessionId(id)) as DraftRow | undefined,
  )

/**
 * The box of one conversation, as its mention HTML; an empty box drops the row, because the text is
 * all it holds. The workspace is written on the insert only: a draft keeps the one it was opened
 * in, and one removed afterwards is stored under the built-in workspace rather than under an id
 * nothing lists.
 */
export const saveChatDraft = (id: string, html: string, containerId: string) => {
  const db = chatDatabase()
  const sessionId = assertSessionId(id)

  if (!html) {
    db.prepare('delete from drafts where id = ?').run(sessionId)

    return
  }

  const now = new Date().toISOString()

  db.prepare(
    `insert into drafts (id, container_id, html, created_at, updated_at) values (?, ?, ?, ?, ?)
     on conflict (id) do update set html = excluded.html, updated_at = excluded.updated_at`,
  ).run(sessionId, liveContainerId(db, containerId), html, now, now)
}

/**
 * Abandoned drafts are the one kind of row nothing else cleans up: a conversation deletes its draft
 * when the first message is sent, and deleting a conversation takes its box with it.
 */
export const pruneChatDrafts = () => {
  chatDatabase()
    .prepare('delete from drafts where updated_at < ?')
    .run(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
  // Same window for the pictures, which no row owns once its draft is gone
  pruneDraftImages(30 * 24 * 60 * 60 * 1000)
}

export type BeginRunInput = {
  sessionId: string
  runId: string
  /** Generated before the request starts, so recovery and retries cannot create a duplicate reply. */
  replyId: string
  /** May be empty: a prompt that carries images needs no words. */
  prompt: string
  /** Stored on the prompt's row as parts, which is also what the replay reads them back from. */
  images?: readonly ChatImage[]
}

/**
 * The reply row, opened empty the moment the run starts. Everything that reads a conversation then
 * sees the same history the request is built from: the run only ever appends to a row that is
 * already there, so a request rebuilt mid-turn — a compaction, a retry — needs no splice.
 */
/** A prompt's images as stored parts; the id is generated here because every part is keyed by one. */
const partsOfImages = (images: readonly ChatImage[] | undefined): ChatPart[] =>
  (images ?? []).map((image) => ({
    id: randomUUID(),
    type: 'image' as const,
    data: image.data,
    mimeType: image.mimeType,
    ...(image.name ? { name: image.name } : {}),
  }))

/** Replaces a prompt's dynamic context part; a retry or an edit must not carry the old one. */
export const setMessageContext = (sessionId: string, messageId: string, text: string) => {
  const db = chatDatabase()
  const row = db
    .prepare('select parts from messages where id = ? and session_id = ?')
    .get(messageId, assertSessionId(sessionId)) as { parts: string | null } | undefined

  if (!row) {
    return
  }

  const kept = (parseChatParts(row.parts) ?? []).filter((part) => part.type !== 'context')
  const parts: ChatPart[] = [...kept, { id: randomUUID(), type: 'context', text }]

  db.prepare('update messages set parts = ? where id = ?').run(JSON.stringify(parts), messageId)
}

// Stamped from the session row at open: that is the model this run reads and uses
const openReply = (
  db: DatabaseSync,
  reply: { id: string; sessionId: string; createdAt: string },
) => {
  const session = db
    .prepare('select provider_id, model_id from sessions where id = ?')
    .get(reply.sessionId) as { provider_id: string; model_id: string } | undefined

  return insertMessage(db, {
    id: reply.id,
    sessionId: reply.sessionId,
    role: 'assistant',
    text: '',
    createdAt: reply.createdAt,
    ...(session ? { model: { providerId: session.provider_id, modelId: session.model_id } } : {}),
    finished: false,
  })
}

/**
 * Writes the user message and the run lease together. If the process dies at any point after this
 * returns, the pair is either both on disk or neither is — there is no state where a lease refers to
 * a message that was never saved.
 */
const beginRunIn = (db: DatabaseSync, input: BeginRunInput) => {
  const sessionId = assertSessionId(input.sessionId)
  const session = db.prepare('select title from sessions where id = ?').get(sessionId) as
    | { title: string }
    | undefined

  if (!session) {
    throw new AppError('chat.notFound')
  }

  const now = new Date().toISOString()
  // The store owns what gets persisted, so the prompt is normalised here rather than trusting every
  // caller to have trimmed it already.
  const prompt = input.prompt.trim()
  const title = session.title || titleFromPrompt(prompt)

  insertMessage(db, {
    id: randomUUID(),
    sessionId,
    role: 'user',
    text: prompt,
    createdAt: now,
    ...(input.images?.length ? { parts: partsOfImages(input.images) } : {}),
  })

  // A new message makes the conversation live again, so an archived one comes back to the list.
  // Writing a message also means the user has read whatever was there before it.
  db.prepare(
    `update sessions set title = ?, updated_at = ?, archived_at = null, unread = 0
      where id = ?`,
  ).run(title, now, sessionId)

  db.prepare('insert into runs (id, session_id, message_id, started_at) values (?, ?, ?, ?)').run(
    input.runId,
    sessionId,
    input.replyId,
    now,
  )

  openReply(db, { id: input.replyId, sessionId, createdAt: now })

  return { title }
}

export const beginRun = (input: BeginRunInput) =>
  transaction(() => beginRunIn(chatDatabase(), input))

// --- regenerate and edit -------------------------------------------------------------------------

/**
 * Drops compaction once the summary covers messages the cut removed: the model would otherwise read
 * a summary of things it can no longer see. A summary still covering existing messages stays.
 */
const dropStaleCompaction = (db: DatabaseSync, sessionId: string) => {
  db.prepare(
    `update sessions set context_summary = null, context_compacted_seq = null,
        context_compacted_at = null, context_estimated_tokens = null
      where id = ? and context_compacted_seq is not null
        and context_compacted_seq > (select coalesce(max(seq), 0) from messages where session_id = ?)`,
  ).run(sessionId, sessionId)
}

/** Marks the conversation live again, the way a fresh message would; a todo list is left as it is. */
const touchSession = (db: DatabaseSync, sessionId: string) => {
  db.prepare('update sessions set updated_at = ?, archived_at = null, unread = 0 where id = ?').run(
    new Date().toISOString(),
    sessionId,
  )
}

const openRunLease = (
  db: DatabaseSync,
  input: { sessionId: string; runId: string; replyId: string },
) => {
  const now = new Date().toISOString()

  db.prepare('insert into runs (id, session_id, message_id, started_at) values (?, ?, ?, ?)').run(
    input.runId,
    input.sessionId,
    input.replyId,
    now,
  )

  openReply(db, { id: input.replyId, sessionId: input.sessionId, createdAt: now })
}

// --- duplicate and fork --------------------------------------------------------------------------

export type DuplicateSessionInput = {
  sourceId: string
  /** Fresh id for the copy, generated before the transaction starts. */
  newId: string
  /** Copy only messages up to this seq (fork); omitted copies the whole conversation. */
  untilSeq?: number
}

/**
 * Copies a conversation, or forks one at a message: a new session receives its own rows up to
 * `untilSeq`. Messages get fresh ids — the primary key is global — and the run history stays behind,
 * since it describes runs of the source. A compaction point is kept only while it still covers
 * messages the copy owns; a fork above it loses the summary, like any cut would.
 */
export const duplicateSession = (input: DuplicateSessionInput) =>
  transaction(() => {
    const db = chatDatabase()
    const sourceId = assertSessionId(input.sourceId)
    const source = db.prepare('select * from sessions where id = ?').get(sourceId) as
      | (SessionRow & {
          run_status: string | null
          unread: number
          archived_at: string | null
          system_prompt: string | null
          prompt_stamp: string | null
          tool_names: string | null
          context_summary: string | null
          context_compacted_seq: number | null
          context_compacted_at: string | null
          context_estimated_tokens: number | null
        })
      | undefined

    if (!source) {
      throw new AppError('chat.notFound')
    }

    const untilSeq = input.untilSeq ?? Number.MAX_SAFE_INTEGER
    const now = new Date().toISOString()
    const title = source.title ? `forked · ${source.title}` : source.title
    // A summary covering messages the copy does not own is dropped, the way any cut past it would
    const compacted = source.context_compacted_seq
    const keepCompaction = compacted !== null && compacted <= untilSeq

    db.prepare(
      `insert into sessions (${sessionsColumns})
       values (?, ?, ?, ?, null, null, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.newId,
      title,
      now,
      now,
      source.provider_id,
      source.model_id,
      source.effort,
      source.container_id,
      source.todos,
      source.system_prompt,
      source.prompt_stamp,
      source.tool_names,
      keepCompaction ? source.context_summary : null,
      keepCompaction ? source.context_compacted_seq : null,
      keepCompaction ? source.context_compacted_at : null,
      keepCompaction ? source.context_estimated_tokens : null,
    )

    const rows = db
      .prepare(
        'select * from messages where session_id = ? and seq <= ? and finished = 1 order by seq',
      )
      .all(sourceId, untilSeq) as MessageRow[]
    const insert = db.prepare(
      `insert into messages (${messagesColumns})
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    // The copy keeps the part ids its parts JSON names, so only the message id has to change
    const copyImages = db.prepare(
      `insert into message_images (message_id, part_id, mime_type, bytes)
       select ?, part_id, mime_type, bytes from message_images where message_id = ?`,
    )

    for (const row of rows) {
      const copyId = randomUUID()

      insert.run(
        copyId,
        input.newId,
        row.seq,
        row.role,
        row.provider_id,
        row.model_id,
        row.parts,
        row.created_at,
        row.error,
        row.interrupted,
        row.stopped,
        row.input_tokens,
        row.output_tokens,
        row.cache_read_tokens,
        row.cache_write_tokens,
        row.total_tokens,
        row.context_breakdown,
        row.usage_totals,
        row.duration_ms,
        row.decode_ms,
        // The select only takes finished rows, so the copy writes the same value the default would
        1,
      )
      copyImages.run(copyId, row.id)
    }

    return input.newId
  })

/**
 * Regenerate: the last reply is cut and the prompt before it runs again. The cut and the new run
 * lease are one transaction, like `beginRunIn` — a crash leaves either the old reply or a recoverable
 * run, never a prompt with nothing after it and no lease.
 */
export const beginRegenerateRun = (input: { sessionId: string; runId: string; replyId: string }) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)
    const last = db
      .prepare('select id, seq, role from messages where session_id = ? order by seq desc limit 1')
      .get(sessionId) as { id: string; seq: number; role: string } | undefined

    if (!last || last.role !== 'assistant') {
      throw new AppError('chat.regenerateMissingReply')
    }

    db.prepare('delete from messages where id = ?').run(last.id)
    touchSession(db, sessionId)
    dropStaleCompaction(db, sessionId)
    openRunLease(db, input)
  })

/**
 * Edit and resend: the prompt is replaced in place and every message after it is cut. Works for any
 * prompt in the history; the UI only offers the last one.
 */
export const beginEditRun = (input: {
  sessionId: string
  messageId: string
  runId: string
  replyId: string
  text: string
  /** The prompt's images as the box holds them: an edit replaces the row's parts with these. */
  images?: readonly ChatImage[]
}) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)
    const row = db
      .prepare('select seq, role from messages where id = ? and session_id = ?')
      .get(input.messageId, sessionId) as { seq: number; role: string } | undefined

    if (!row || row.role !== 'user') {
      throw new AppError('chat.editMissingPrompt')
    }

    const text = input.text.trim()
    const parts = [
      ...(text ? [{ id: randomUUID(), type: 'text' as const, text }] : []),
      ...partsOfImages(input.images),
    ]

    db.prepare('update messages set parts = ? where id = ?').run(
      storeParts(db, input.messageId, parts, 'replace'),
      input.messageId,
    )
    db.prepare('delete from messages where session_id = ? and seq > ?').run(sessionId, row.seq)
    // The turns above this prompt are gone, so their snapshots have nothing left to roll back to
    dropCheckpointsFrom(sessionId, row.seq + 1)
    touchSession(db, sessionId)
    dropStaleCompaction(db, sessionId)
    openRunLease(db, input)
  })

/** Rollback: removes the prompt and everything after it; the prompt goes back to the composer. */
export const rollbackToPrompt = (input: { sessionId: string; messageId: string }) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)
    const row = db
      .prepare('select seq, role from messages where id = ? and session_id = ?')
      .get(input.messageId, sessionId) as { seq: number; role: string } | undefined

    if (!row || row.role !== 'user') {
      throw new AppError('chat.rollbackMissingPrompt')
    }

    db.prepare('delete from messages where session_id = ? and seq >= ?').run(sessionId, row.seq)
    // The prompt itself is gone: nothing can be rewound to these snapshots any more
    dropCheckpointsFrom(sessionId, row.seq)
    touchSession(db, sessionId)
    dropStaleCompaction(db, sessionId)
  })

export type StartSessionInput = {
  id: string
  containerId: string
  model: ChatModelRef
  effort: ChatThinkingLevel
  prompt: string
  images?: readonly ChatImage[]
  runId: string
  replyId: string
}

/**
 * Creates the conversation and its first turn in one transaction. That is what keeps an empty
 * conversation from ever existing: until this runs there is only a draft row, so a process that dies
 * between "New chat" and the first message leaves nothing behind that looks like a conversation.
 */
export const startSession = (input: StartSessionInput) => {
  const begun = transaction(() => {
    const db = chatDatabase()
    const id = assertSessionId(input.id)
    const now = new Date().toISOString()

    // `or ignore`: a second submit for the same id must reuse the row, not fail or replace its model
    db.prepare(
      `insert or ignore into sessions
         (id, container_id, title, created_at, updated_at, provider_id, model_id, effort)
       values (?, ?, '', ?, ?, ?, ?, ?)`,
    ).run(
      id,
      liveContainerId(db, assertContainerId(input.containerId)),
      now,
      now,
      input.model.providerId,
      input.model.modelId,
      input.effort,
    )

    const begun = beginRunIn(db, {
      sessionId: id,
      runId: input.runId,
      replyId: input.replyId,
      prompt: input.prompt,
      ...(input.images ? { images: input.images } : {}),
    })

    // The draft has become a conversation; its row must not outlive it
    db.prepare('delete from drafts where id = ?').run(id)

    return begun
  })

  // After the commit, never inside it: a rollback must not leave a draft whose pictures are gone
  forgetDraftImages(input.id)

  return begun
}

/**
 * The parts streamed so far, as one row per run. A tool output or a thinking block never reaches
 * chunks, so this is what lets a recovered reply show the steps it took instead of a wall of text,
 * and it is also where the text itself lives. Replaced whole rather than appended: a snapshot is
 * the whole story, and thinking and tool steps are not append-only.
 */
export const saveReplyParts = (runId: string, parts: readonly ChatPart[]) => {
  const db = chatDatabase()
  const row = db.prepare('select message_id from runs where id = ?').get(runId) as
    | { message_id: string }
    | undefined

  if (!row) {
    return
  }

  db.prepare('update messages set parts = ? where id = ?').run(
    storeParts(db, row.message_id, parts, 'merge'),
    row.message_id,
  )
}

export type RunOutcome = 'done' | 'error' | 'aborted'

export type FinishRunInput = {
  runId: string
  parts?: ChatPart[]
  error?: string
  usage?: ChatUsage
  durationMs?: number
  decodeMs?: number
  outcome: RunOutcome
  /** A window had the conversation on screen, so the reply that landed is already read. */
  read?: boolean
}

/**
 * Closes the reply the run was writing and the lease together. The row already exists, so this is
 * the moment it stops being provisional: the final parts replace whatever the snapshots had written,
 * and the row joins the conversation every reader sees.
 */
export const finishRun = (input: FinishRunInput) =>
  transaction(() => {
    const db = chatDatabase()
    const run = db
      .prepare('select id, session_id, message_id from runs where id = ?')
      .get(input.runId) as RunRow | undefined

    if (!run) {
      // The session was deleted while the reply was in flight; there is nothing left to attach it to
      return
    }

    const now = new Date().toISOString()
    const stopped = input.outcome === 'aborted'

    if (input.parts?.length || input.error) {
      const parts = input.parts?.length ? input.parts : []

      db.prepare(
        `update messages set parts = ?, error = ?, interrupted = 0, stopped = ?,
             input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,
             total_tokens = ?, context_breakdown = ?, usage_totals = ?, duration_ms = ?,
             decode_ms = ?, finished = 1
           where id = ? and session_id = ?`,
      ).run(
        storeParts(db, run.message_id, parts, 'merge'),
        input.error ?? null,
        stopped ? 1 : 0,
        input.usage?.input ?? null,
        input.usage?.output ?? null,
        input.usage?.cacheRead ?? null,
        input.usage?.cacheWrite ?? null,
        input.usage?.totalTokens ?? null,
        input.usage?.context ? JSON.stringify(input.usage.context) : null,
        input.usage?.totals ? JSON.stringify(input.usage.totals) : null,
        input.durationMs ?? null,
        input.decodeMs ?? null,
        run.message_id,
        run.session_id,
      )
    } else if (stopped) {
      // Nothing was said, but the reader still has to see that the prompt was stopped rather than
      // left hanging: the row keeps the mark and replays as nothing, so the transcript is unchanged
      db.prepare(
        'update messages set stopped = 1, finished = 1, interrupted = 0 where id = ? and session_id = ?',
      ).run(run.message_id, run.session_id)
    } else {
      // A run that produced nothing leaves nothing behind: no empty bubble for the reader
      db.prepare('delete from messages where id = ? and session_id = ?').run(
        run.message_id,
        run.session_id,
      )
    }

    db.prepare('update runs set ended_at = ?, outcome = ? where id = ?').run(
      now,
      input.outcome,
      input.runId,
    )
    // The read mark lands with the outcome, so a reply in an open window is never briefly unread.
    db.prepare('update sessions set updated_at = ?, run_status = ?, unread = ? where id = ?').run(
      now,
      stopped ? null : input.outcome,
      stopped || input.read ? 0 : 1,
      run.session_id,
    )
  })

/**
 * Called once at startup. The app holds a single-instance lock and no code re-opens a lease, so any
 * lease still open here belongs to a process that is no longer running: the reply row already holds
 * whatever the last snapshot wrote, so this only has to stop calling it provisional and say what
 * happened.
 *
 * The old pid is not checked on purpose — after a reboot it can be recycled, which would make a real
 * crash look alive. The lock is the stronger signal.
 */
export const recoverInterruptedRuns = () =>
  transaction(() => {
    const db = chatDatabase()
    const runs = db
      .prepare(
        'select id, session_id, message_id from runs where ended_at is null order by started_at',
      )
      .all() as RunRow[]

    const recovered: string[] = []

    for (const run of runs) {
      const now = new Date().toISOString()

      db.prepare('update messages set interrupted = 1, finished = 1 where id = ?').run(
        run.message_id,
      )
      db.prepare(`update runs set ended_at = ?, outcome = 'interrupted' where id = ?`).run(
        now,
        run.id,
      )
      db.prepare(
        `update sessions set updated_at = ?, run_status = 'interrupted', unread = 1 where id = ?`,
      ).run(now, run.session_id)
      recovered.push(run.session_id)
    }

    return recovered
  })
