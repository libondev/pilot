import type {
  ChatContainer,
  ChatContainerKind,
  ChatDraft,
  ChatMessage,
  ChatModelRef,
  ChatPart,
  ChatRole,
  ChatSession,
  ChatSessionSummary,
  ChatThinkingLevel,
  ChatTodo,
  ChatUsage,
  StoredChatSessionStatus,
  WorkspaceRoot,
} from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chatDatabase, transaction } from './chat-db.js'
import {
  chatSessionIdPattern,
  defaultChatContainerId,
  defaultChatThinkingLevel,
  isChatThinkingLevel,
  parseChatParts,
  parseChatTodos,
  parseChatUsageContext,
} from './chat.js'
import { parseWorkspaceRoots, readWorkspaceRoots } from './workspace-file.js'

// Every row maps back to the same `ChatSession` shape the renderer already understands, so the IPC
// contract did not change when the storage did.

/** A summary before the main process resolves `status`, whose `running` value is never stored. */
export type ChatSessionRecord = Omit<ChatSessionSummary, 'status'> & {
  status: StoredChatSessionStatus
}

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
}

type SummaryRow = SessionRow & { draft: number; archived_at: string | null; status: string }

type DraftRow = {
  id: string
  container_id: string
  text: string
  provider_id: string | null
  model_id: string | null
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
  role: string
  content: string
  parts: string | null
  created_at: string
  error: string | null
  interrupted: number
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  total_tokens: number | null
  context_breakdown: string | null
  duration_ms: number | null
}

type RunRow = {
  id: string
  session_id: string
  message_id: string
}

const assertSessionId = (id: string) => {
  if (!chatSessionIdPattern.test(id)) {
    throw new Error('Invalid session id.')
  }

  return id
}

const assertContainerId = (id: string) => {
  if (!chatSessionIdPattern.test(id)) {
    throw new Error('Invalid container id.')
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

  return {
    input: row.input_tokens ?? 0,
    output: row.output_tokens ?? 0,
    cacheRead: row.cache_read_tokens ?? 0,
    cacheWrite: row.cache_write_tokens ?? 0,
    totalTokens: row.total_tokens ?? 0,
    ...(context ? { context } : {}),
  }
}

const messageOf = (row: MessageRow): ChatMessage => {
  const usage = usageOf(row)
  const parts = parseChatParts(row.parts)

  return {
    id: row.id,
    role: roleOf(row.role),
    content: row.content,
    createdAt: row.created_at,
    ...(parts?.length ? { parts } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.interrupted ? { interrupted: true } : {}),
    ...(usage ? { usage } : {}),
    ...(typeof row.duration_ms === 'number' ? { durationMs: row.duration_ms } : {}),
  }
}

const statusOf = (value: string): StoredChatSessionStatus => {
  if (value === 'done' || value === 'error' || value === 'interrupted') {
    return value
  }

  return 'read'
}

const summaryOf = (row: SummaryRow): ChatSessionRecord => ({
  id: row.id,
  containerId: row.container_id,
  title: row.title,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  model: { providerId: row.provider_id, modelId: row.model_id },
  draft: Boolean(row.draft),
  archived: row.archived_at !== null,
  status: statusOf(row.status),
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
      throw new Error('Unknown chat container.')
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
    text: row.text,
    model:
      row.provider_id !== null && row.model_id !== null
        ? { providerId: row.provider_id, modelId: row.model_id }
        : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

type NewMessage = {
  id: string
  sessionId: string
  role: ChatRole
  content: string
  createdAt: string
  parts?: ChatPart[]
  error?: string
  usage?: ChatUsage
  durationMs?: number
  interrupted?: boolean
}

// `seq` is assigned inside the statement so two writers cannot read the same maximum and then both
// insert it: the insert is atomic and the unique index fails the loser.
const insertMessage = (db: DatabaseSync, message: NewMessage) => {
  db.prepare(
    `insert into messages
       (id, session_id, seq, role, content, parts, created_at, error, interrupted,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
        context_breakdown, duration_ms)
     values (?, ?, (select coalesce(max(seq), 0) + 1 from messages where session_id = ?),
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    message.id,
    message.sessionId,
    message.sessionId,
    message.role,
    message.content,
    message.parts?.length ? JSON.stringify(message.parts) : null,
    message.createdAt,
    message.error ?? null,
    message.interrupted ? 1 : 0,
    message.usage?.input ?? null,
    message.usage?.output ?? null,
    message.usage?.cacheRead ?? null,
    message.usage?.cacheWrite ?? null,
    message.usage?.totalTokens ?? null,
    message.usage?.context ? JSON.stringify(message.usage.context) : null,
    message.durationMs ?? null,
  )
}

export const readChatSession = (id: string): ChatSession | undefined => {
  const db = chatDatabase()
  const row = db
    .prepare(
      `select id, container_id, title, created_at, updated_at, provider_id, model_id, effort, todos
         from sessions where id = ?`,
    )
    .get(assertSessionId(id)) as SessionRow | undefined

  if (!row) {
    return undefined
  }

  const messages = db
    .prepare(
      `select id, role, content, parts, created_at, error, interrupted,
              input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              total_tokens, context_breakdown, duration_ms
         from messages where session_id = ? order by seq`,
    )
    .all(id) as MessageRow[]

  return {
    version: 1,
    id: row.id,
    containerId: row.container_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    model: { providerId: row.provider_id, modelId: row.model_id },
    effort: effortOf(row.effort),
    messages: messages.map(messageOf),
    todos: parseChatTodos(row.todos),
  }
}

// Ordered by creation, not by activity: a conversation keeps its place when it is answered, which is
// what makes a long list stay navigable.
// Drafts are listed beside sessions so a conversation that was typed into but never sent can still
// be navigated back to. Only drafts that carry a model are conversations; a row without one is just
// the unsent text of a conversation that already exists, and listing it would duplicate that entry.
// Archived conversations stay in the list, flagged: the sidebar filters them rather than dropping
// them, because the renderer needs them to offer a way back.
export const listChatSessions = (): ChatSessionRecord[] => {
  const rows = chatDatabase()
    .prepare(
      `select id, container_id, title, created_at, updated_at, archived_at, provider_id, model_id,
              status, 0 as draft
         from sessions
       union all
       select id, container_id, '' as title, created_at, updated_at, null as archived_at,
              provider_id, model_id, 'read' as status, 1 as draft
         from drafts
        where provider_id is not null and model_id is not null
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
    .prepare(`update sessions set status = 'read' where id = ? and status <> 'read'`)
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

/** Stored once, on the first run. Like the model and the plan, it does not make the row newer. */
export const updateSessionSystemPrompt = (id: string, prompt: string) => {
  chatDatabase()
    .prepare('update sessions set system_prompt = ? where id = ?')
    .run(prompt, assertSessionId(id))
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

/** A rename is not a message either: the conversation keeps its place in the list. */
export const renameChatSession = (id: string, title: string): ChatSession => {
  const session = readChatSession(id)

  if (!session) {
    throw new Error('Unknown chat session.')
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
}

const draftColumns = 'id, container_id, text, provider_id, model_id, created_at, updated_at'

export const readChatDraft = (id: string): ChatDraft | undefined =>
  draftOf(
    chatDatabase()
      .prepare(`select ${draftColumns} from drafts where id = ?`)
      .get(assertSessionId(id)) as DraftRow | undefined,
  )

/**
 * Records the model the conversation will start with, creating the draft row if it does not exist.
 * It is also how a draft's model is changed, so any text already typed is preserved.
 */
export const saveDraftModel = (id: string, containerId: string, model: ChatModelRef) => {
  const db = chatDatabase()
  const now = new Date().toISOString()

  db.prepare(
    `insert into drafts (id, container_id, text, provider_id, model_id, created_at, updated_at)
     values (?, ?, '', ?, ?, ?, ?)
     on conflict (id) do update set
       container_id = excluded.container_id,
       provider_id = excluded.provider_id,
       model_id = excluded.model_id,
       updated_at = excluded.updated_at`,
  ).run(
    assertSessionId(id),
    liveContainerId(db, assertContainerId(containerId)),
    model.providerId,
    model.modelId,
    now,
    now,
  )
}

/**
 * The unsent text of one conversation. Clearing it drops the row for a conversation that already
 * exists, while a draft keeps its row: that row is what the sidebar lists.
 */
export const saveDraftText = (id: string, text: string) => {
  const db = chatDatabase()
  const sessionId = assertSessionId(id)

  if (!text) {
    db.prepare('delete from drafts where id = ? and provider_id is null').run(sessionId)

    return
  }

  const now = new Date().toISOString()

  db.prepare(
    `insert into drafts (id, container_id, text, created_at, updated_at) values (?, ?, ?, ?, ?)
     on conflict (id) do update set text = excluded.text, updated_at = excluded.updated_at`,
  ).run(sessionId, defaultChatContainerId, text, now, now)
}

/**
 * Abandoned drafts are the one kind of row nothing else cleans up: a conversation deletes its draft
 * when the first message is sent, and deleting a conversation takes its text with it.
 */
export const pruneChatDrafts = () => {
  const db = chatDatabase()
  const now = Date.now()

  // A draft nobody typed into is just a click on "New chat", so it expires quickly
  db.prepare(
    `delete from drafts where provider_id is not null and text = '' and updated_at < ?`,
  ).run(new Date(now - 24 * 60 * 60 * 1000).toISOString())
  db.prepare('delete from drafts where updated_at < ?').run(
    new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString(),
  )
}

const titleFrom = (text: string) => {
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? ''

  return firstLine.slice(0, 60)
}

export type BeginRunInput = {
  sessionId: string
  runId: string
  /** Generated before the request starts, so recovery and retries cannot create a duplicate reply. */
  replyId: string
  prompt: string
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
    throw new Error('Unknown chat session.')
  }

  const now = new Date().toISOString()
  // The store owns what gets persisted, so the prompt is normalised here rather than trusting every
  // caller to have trimmed it already.
  const prompt = input.prompt.trim()
  const title = session.title || titleFrom(prompt)

  insertMessage(db, {
    id: randomUUID(),
    sessionId,
    role: 'user',
    content: prompt,
    createdAt: now,
  })

  // A new message makes the conversation live again, so an archived one comes back to the list.
  // Writing a message also means the user has read whatever was there before it.
  db.prepare(
    `update sessions set title = ?, updated_at = ?, archived_at = null, status = 'read'
      where id = ?`,
  ).run(title, now, sessionId)

  db.prepare('insert into runs (id, session_id, message_id, started_at) values (?, ?, ?, ?)').run(
    input.runId,
    sessionId,
    input.replyId,
    now,
  )

  return { title }
}

export const beginRun = (input: BeginRunInput) =>
  transaction(() => beginRunIn(chatDatabase(), input))

export type StartSessionInput = {
  id: string
  containerId: string
  model: ChatModelRef
  effort: ChatThinkingLevel
  prompt: string
  runId: string
  replyId: string
}

/**
 * Creates the conversation and its first turn in one transaction. That is what keeps an empty
 * conversation from ever existing: until this runs there is only a draft row, so a process that dies
 * between "New chat" and the first message leaves nothing behind that looks like a conversation.
 */
export const startSession = (input: StartSessionInput) =>
  transaction(() => {
    const db = chatDatabase()
    const id = assertSessionId(input.id)
    const now = new Date().toISOString()

    // `or ignore`: a second submit for the same id must reuse the row, not fail or replace its model
    db.prepare(
      `insert or ignore into sessions
         (id, container_id, version, title, created_at, updated_at, provider_id, model_id, effort)
       values (?, ?, 1, '', ?, ?, ?, ?, ?)`,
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
    })

    // The draft has become a conversation; its row must not outlive it
    db.prepare('delete from drafts where id = ?').run(id)

    return begun
  })

/**
 * One throttled snapshot of the text streamed so far. Deliberately not in a transaction with
 * anything else: it is written often, and losing the newest chunk costs at most one flush window.
 */
export const appendRunChunk = (runId: string, content: string) => {
  chatDatabase()
    .prepare(
      `insert into run_chunks (run_id, seq, content)
       values (?, (select coalesce(max(seq), 0) + 1 from run_chunks where run_id = ?), ?)`,
    )
    .run(runId, runId, content)
}

export type RunOutcome = 'done' | 'error' | 'aborted'

/** A run the user stopped is one they were watching, so it counts as read. */
const statusForOutcome = (outcome: RunOutcome): StoredChatSessionStatus =>
  outcome === 'aborted' ? 'read' : outcome

export type FinishRunInput = {
  runId: string
  content: string
  parts?: ChatPart[]
  error?: string
  usage?: ChatUsage
  durationMs?: number
  outcome: RunOutcome
}

/** Closes the lease and stores the reply in one transaction, after which the chunks are redundant. */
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

    if (input.content || input.parts?.length || input.error) {
      insertMessage(db, {
        id: run.message_id,
        sessionId: run.session_id,
        role: 'assistant',
        content: input.content,
        createdAt: now,
        ...(input.parts?.length ? { parts: input.parts } : {}),
        ...(input.error ? { error: input.error } : {}),
        ...(input.usage ? { usage: input.usage } : {}),
        ...(typeof input.durationMs === 'number' ? { durationMs: input.durationMs } : {}),
      })
    }

    db.prepare('delete from run_chunks where run_id = ?').run(input.runId)
    db.prepare('update runs set ended_at = ?, outcome = ? where id = ?').run(
      now,
      input.outcome,
      input.runId,
    )
    db.prepare('update sessions set updated_at = ?, status = ? where id = ?').run(
      now,
      statusForOutcome(input.outcome),
      run.session_id,
    )
  })

/**
 * Called once at startup. The app holds a single-instance lock and no code re-opens a lease, so any
 * lease still open here belongs to a process that is no longer running: its snapshots become the
 * reply, marked as interrupted rather than presented as a finished answer.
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
      const chunks = db
        .prepare('select content from run_chunks where run_id = ? order by seq')
        .all(run.id) as { content: string }[]
      const content = chunks.map((chunk) => chunk.content).join('')
      const stored = db.prepare('select 1 from messages where id = ?').get(run.message_id)
      const now = new Date().toISOString()

      // A crash between storing the reply and closing the lease would otherwise duplicate it
      if (!stored) {
        insertMessage(db, {
          id: run.message_id,
          sessionId: run.session_id,
          role: 'assistant',
          content,
          createdAt: now,
          interrupted: true,
        })
      }

      db.prepare('delete from run_chunks where run_id = ?').run(run.id)
      db.prepare(`update runs set ended_at = ?, outcome = 'interrupted' where id = ?`).run(
        now,
        run.id,
      )
      db.prepare(`update sessions set updated_at = ?, status = 'interrupted' where id = ?`).run(
        now,
        run.session_id,
      )
      recovered.push(run.session_id)
    }

    return recovered
  })
