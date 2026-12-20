import type { AgentToolSnapshot } from '../tools/tool-catalog.js'
import type {
  ChatContainer,
  ChatContainerKind,
  ChatContextCompaction,
  ChatDraft,
  ChatEffortLevel,
  ChatHistory,
  ChatHistoryEntry,
  ChatImage,
  ChatMessage,
  ChatMessagePage,
  ChatModelRef,
  ChatPart,
  ChatPicture,
  ChatRole,
  ChatRunStatus,
  ChatSession,
  ChatSessionSummary,
  ChatTodo,
  ChatUsage,
  ChatUsageRequest,
  ChatUsageTotals,
  WorkspaceRoot,
} from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { AppError } from '../core/app-error.js'
import { isRecord } from '../core/guards.js'
import { parseAgentToolSnapshot } from '../tools/tool-catalog.js'
import { rootAvailable } from '../workspace/availability.js'
import { sameWorkspaceLocation } from '../workspace/connections.js'
import { chatDatabase, messagesColumns, sessionsColumns, transaction } from './chat-db.js'
import { titleFromPrompt } from './chat-title.js'
import {
  chatHistoryPageChars,
  chatHistoryPageRawChars,
  chatSessionIdPattern,
  defaultChatContainerId,
  imagePartChars,
  modelValueOf,
  outputImagePartChars,
  pageStartOf,
  parseChatParts,
  historyEntryOf,
  parseChatTodos,
  parseChatUsageContext,
  parseChatUsageTotals,
  parseCompactionSegments,
  parseModelValue,
  persistedPartOf,
} from './chat.js'
import { dropCheckpointsFrom } from './checkpoints.js'
import { forgetDraftImages, pruneDraftImages } from './draft-images.js'
import { parseWorkspaceRoots } from './workspace-file.js'

/** Memory state added by the main process on the way out, never stored. */
type ChatSessionRecord = Omit<ChatSessionSummary, 'running' | 'waiting'>

type SessionRow = {
  id: string
  container_id: string
  title: string
  title_auto: number
  created_at: string
  updated_at: string
  provider_id: string
  model_id: string
  effort: ChatEffortLevel
  agent_id: string | null
  todos: string | null
  system_prompt: string | null
  prompt_stamp: string | null
  tool_names: string | null
  agent_tools: string | null
  context_summary: string | null
  context_compacted_seq: number | null
  context_compacted_at: string | null
  context_estimated_tokens: number | null
  prune_before_seq: number | null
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
  run_status: ChatRunStatus | null
  unread: number
}

type DraftRow = {
  id: string
  container_id: string
  agent_id: string | null
  model: string | null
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
  created_at: string
}

type MessageRow = {
  id: string
  seq: number
  role: ChatRole
  provider_id: string | null
  model_id: string | null
  parts: string | null
  transcript: string | null
  display: string | null
  created_at: string
  error: string | null
  interrupted: number
  stopped: number
  finished: number
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  total_tokens: number | null
  context_breakdown: string | null
  usage_totals: string | null
  duration_ms: number | null
  response_ms: number | null
  ttft_ms: number | null
  variant_index: number
  variant_count: number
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

const usageOf = (row: MessageRow): ChatUsage | undefined => {
  const stored = [
    row.input_tokens,
    row.output_tokens,
    row.cache_read_tokens,
    row.cache_write_tokens,
    row.total_tokens,
  ]
  const totals = parseChatUsageTotals(row.usage_totals)

  // A reply a tool spent tokens on has totals but no request of its own to fill the columns
  if (stored.every((value) => value === null) && !totals) {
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
    ...(totals ? { totals } : {}),
  }
}

// The plain text lives only in the text parts
const textContentOf = (parts: ChatPart[]) =>
  parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')

/** A tool's own pictures and a picture part both land in `message_images`; other parts carry none. */
const picturesOf = (part: ChatPart) => {
  if (part.type === 'tool') {
    return part.images ?? []
  }

  if (part.type === 'image' || part.type === 'output-image') {
    return [part]
  }

  return []
}

/**
 * A picture's bytes move to `message_images` and the JSON keeps the reference. `replace` drops the image
 * rows first; `merge` only adds what is new, so a snapshot does not rewrite a picture every tick.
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

  const pictures = parts.flatMap(picturesOf)

  if (pictures.length) {
    const known = db.prepare('select 1 from message_images where message_id = ? and part_id = ?')
    const insert = db.prepare(
      'insert into message_images (message_id, part_id, mime_type, bytes) values (?, ?, ?, ?)',
    )

    for (const picture of pictures) {
      if (picture.data === undefined || known.get(messageId, picture.id)) {
        continue
      }

      insert.run(messageId, picture.id, picture.mimeType, Buffer.from(picture.data, 'base64'))
    }
  }

  const refs = parts.map(persistedPartOf)

  return refs.length ? JSON.stringify(refs) : null
}

const messageOf = (row: MessageRow): ChatMessage => {
  const usage = usageOf(row)
  const parts = parseChatParts(row.parts)
  // A stopped run is not a failure: the column is the only place a stop is read from
  const stopped = Boolean(row.stopped)
  const error = row.error && !stopped ? row.error : undefined

  return {
    id: row.id,
    seq: row.seq,
    role: row.role,
    content: textContentOf(parts ?? []),
    ...(row.display ? { display: row.display } : {}),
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
    ...(typeof row.response_ms === 'number' ? { responseMs: row.response_ms } : {}),
    ...(typeof row.ttft_ms === 'number' ? { ttftMs: row.ttft_ms } : {}),
    ...(row.role === 'assistant'
      ? { variantIndex: row.variant_index, variantCount: row.variant_count }
      : {}),
  }
}

// A row with no parts and no note has nothing to render
const isBlank = (message: ChatMessage) =>
  !message.parts?.length && !message.error && !message.interrupted && !message.stopped

const summaryOf = (row: SummaryRow): ChatSessionRecord => ({
  id: row.id,
  containerId: row.container_id,
  title: row.title,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  model: { providerId: row.provider_id, modelId: row.model_id },
  archived: row.archived_at !== null,
  runStatus: row.run_status,
  unread: row.unread === 1,
})

const kindOf = (value: string): ChatContainerKind => {
  if (value === 'folder' || value === 'workspace' || value === 'group') {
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

// A missing root only costs the workspace its path: the messages are in the database, so conversations
// stay readable and are only marked as detached.
const availableOf = ({ kind, roots }: { kind: ChatContainerKind; roots: WorkspaceRoot[] }) =>
  kind === 'default' || kind === 'group' || roots.some(rootAvailable)

const containerOf = (row: ContainerRow): ChatContainer => {
  const kind = kindOf(row.kind)
  const roots = rootsOf(row.roots)

  return {
    id: row.id,
    kind,
    name: row.name,
    roots,
    file: row.file,
    createdAt: row.created_at,
    available: availableOf({ kind, roots }),
  }
}

const containerColumns = 'id, kind, name, roots, file, created_at'

/** A row that names a container nothing lists would vanish from the tree; it lands in the built-in one. */
const liveContainerId = (db: DatabaseSync, id: string) =>
  id === defaultChatContainerId || db.prepare('select 1 from containers where id = ?').get(id)
    ? id
    : defaultChatContainerId

export const readChatContainer = (id: string): ChatContainer | undefined => {
  const row = chatDatabase()
    .prepare(`select ${containerColumns} from containers where id = ?`)
    .get(assertContainerId(id)) as ContainerRow | undefined

  return row ? containerOf(row) : undefined
}

export const listChatContainers = (): ChatContainer[] =>
  (
    chatDatabase()
      .prepare(`select ${containerColumns} from containers order by kind = 'default' desc, name`)
      .all() as ContainerRow[]
  ).map(containerOf)

type NewChatContainer = {
  kind: Exclude<ChatContainerKind, 'default'>
  name: string
  roots: WorkspaceRoot[]
  file: string | null
}

/** Opening the same folder or workspace file twice returns the container that already exists. */
export const addChatContainer = (input: NewChatContainer): ChatContainer => {
  const db = chatDatabase()
  const roots = JSON.stringify(input.roots)
  let existing: ContainerRow | undefined

  if (input.kind === 'folder') {
    existing = (
      db
        .prepare(`select ${containerColumns} from containers where kind = 'folder'`)
        .all() as ContainerRow[]
    ).find((row) => {
      const current = rootsOf(row.roots)

      return (
        current.length === input.roots.length &&
        current.every((root, index) => sameWorkspaceLocation(root, input.roots[index]!))
      )
    })
  } else if (input.file) {
    existing = db
      .prepare(`select ${containerColumns} from containers where file = ?`)
      .get(input.file) as ContainerRow | undefined
  }

  if (existing) {
    // A workspace file stored with no roots could not be read then; re-importing fills them in
    if (input.kind === 'workspace' && rootsOf(existing.roots).length === 0 && input.roots.length) {
      return writeRoots(existing, input.roots)
    }

    return containerOf(existing)
  }

  const id = randomUUID()
  const now = new Date().toISOString()

  db.prepare(
    `insert into containers (id, kind, name, roots, file, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.kind, input.name, roots, input.file, now, now)

  return containerOf({
    id,
    kind: input.kind,
    name: input.name,
    roots,
    file: input.file,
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

    db.prepare(
      'update sessions set container_id = ?, system_prompt = null, prompt_stamp = null where container_id = ?',
    ).run(defaultChatContainerId, containerId)
    db.prepare('update drafts set container_id = ? where container_id = ?').run(
      defaultChatContainerId,
      containerId,
    )
    db.prepare(`delete from containers where id = ? and kind <> 'default'`).run(containerId)
  })

/** The built-in one is shown under a localized name, so its stored name is left alone. */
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

const editableContainer = (id: string) => {
  const containerId = assertContainerId(id)
  const row = chatDatabase()
    .prepare(`select ${containerColumns} from containers where id = ?`)
    .get(containerId) as ContainerRow | undefined

  if (!row || kindOf(row.kind) === 'default') {
    throw new AppError('chat.containerMissing')
  }

  return row
}

const writeRoots = (row: ContainerRow, roots: WorkspaceRoot[]): ChatContainer =>
  transaction(() => {
    const db = chatDatabase()
    const stored = { ...row, roots: JSON.stringify(roots) }

    db.prepare('update containers set roots = ?, updated_at = ? where id = ?').run(
      stored.roots,
      new Date().toISOString(),
      row.id,
    )
    clearContainerFrozenContext(row.id)

    return containerOf(stored)
  })

/** A folder joins the workspace; one already listed is left as it is. */
export const addChatContainerRoot = (id: string, root: WorkspaceRoot): ChatContainer => {
  const row = editableContainer(id)
  const roots = rootsOf(row.roots)

  if (roots.some((existing) => sameWorkspaceLocation(existing, root))) {
    return containerOf(row)
  }

  if (roots.length > 0 && roots[0]!.connectionId !== root.connectionId) {
    throw new AppError('chat.connectionMismatch')
  }

  roots.push(root)

  return writeRoots(row, roots)
}

/** Only the root goes; the folder and everything in it stay on disk. */
export const removeChatContainerRoot = (id: string, index: number): ChatContainer => {
  const row = editableContainer(id)
  const roots = rootsOf(row.roots)

  if (roots.length <= 1) {
    throw new AppError('chat.lastWorkspaceRoot')
  }

  if (!Number.isInteger(index) || index < 0 || index >= roots.length) {
    throw new AppError('chat.invalid')
  }

  roots.splice(index, 1)

  return writeRoots(row, roots)
}

const draftOf = (row: DraftRow | undefined): ChatDraft | undefined => {
  if (!row) {
    return undefined
  }

  return {
    id: row.id,
    containerId: row.container_id ?? defaultChatContainerId,
    agentId: row.agent_id ?? null,
    model: parseModelValue(row.model),
    html: row.html,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

type NewMessage = {
  id: string
  sessionId: string
  role: ChatRole
  /** Stored as its first text part. */
  text: string
  /** When it differs from `text` (a `/` command and its expansion). */
  display?: string
  createdAt: string
  parts?: ChatPart[]
  error?: string
  usage?: ChatUsage
  model?: ChatModelRef
  durationMs?: number
  responseMs?: number
  ttftMs?: number
  interrupted?: boolean
  stopped?: boolean
  /** What this row sends to the model; null when it contributes no message of its own. */
  transcript?: string
  /** False for the reply a run is still writing. */
  finished?: boolean
  /** Which answer it is, and how many the prompt has. */
  variantIndex?: number
  variantCount?: number
}

// `seq` is assigned inside the statement so two writers cannot read the same maximum and both insert it.
const insertMessage = (db: DatabaseSync, message: NewMessage) => {
  const parts = [
    ...(message.text ? [{ id: randomUUID(), type: 'text' as const, text: message.text }] : []),
    ...(message.parts ?? []),
  ]
  // The row names the picture parts, but the bytes can only be written once that row exists: their
  // foreign key points at it. The insert lands first, the blobs follow.
  const refs = parts.map(persistedPartOf)

  db.prepare(
    `insert into messages (${messagesColumns})
     values (?, ?, (select coalesce(max(seq), 0) + 1 from messages where session_id = ?),
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    message.id,
    message.sessionId,
    message.sessionId,
    message.role,
    message.model?.providerId ?? null,
    message.model?.modelId ?? null,
    refs.length ? JSON.stringify(refs) : null,
    message.createdAt,
    message.error ?? null,
    message.interrupted ? 1 : 0,
    message.stopped ? 1 : 0,
    message.usage?.input ?? null,
    message.usage?.output ?? null,
    message.usage?.cacheRead ?? null,
    message.usage?.cacheWrite ?? null,
    message.usage?.totalTokens ?? null,
    message.usage?.context ? JSON.stringify(message.usage.context) : null,
    message.usage?.totals ? JSON.stringify(message.usage.totals) : null,
    message.durationMs ?? null,
    message.responseMs ?? null,
    message.ttftMs ?? null,
    message.finished === false ? 0 : 1,
    message.variantIndex ?? 0,
    message.variantCount ?? 1,
    message.transcript ?? null,
    // The shorthand is only worth storing when it says something the sent text does not
    message.display && message.display !== message.text ? message.display : null,
  )

  storeParts(db, message.id, parts, 'merge')
}

/** Complete or absent: a half-written value reads as no compaction, so the full history replays. */
const compactionOf = (row: SessionRow): ChatContextCompaction | undefined => {
  const estimated = row.context_estimated_tokens
  const segments = parseCompactionSegments(row.context_summary)

  if (
    !segments ||
    row.context_compacted_seq === null ||
    !row.context_compacted_at ||
    estimated === null
  ) {
    return undefined
  }

  return {
    segments,
    compactedSeq: row.context_compacted_seq,
    compactedAt: row.context_compacted_at,
    estimatedTokens: estimated,
  }
}

const messageColumns = `id, seq, role, provider_id, model_id, parts, display, created_at, error, interrupted, stopped,
  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  total_tokens, context_breakdown, usage_totals, duration_ms, response_ms, ttft_ms,
  variant_index, variant_count`

// Writes store compact JSON; avoid json_valid reparsing every old row just to detect blanks.
const visibleMessageCondition = `((parts is not null and parts not in ('', '[]', 'null'))
  or error is not null or interrupted = 1 or stopped = 1)`

const readSessionRow = (id: string): SessionRow | undefined =>
  chatDatabase()
    .prepare(
      `select id, container_id, agent_id, title, title_auto, created_at, updated_at, provider_id,
              model_id, effort, todos, context_summary, context_compacted_seq, context_compacted_at,
              context_estimated_tokens
         from sessions where id = ?`,
    )
    .get(assertSessionId(id)) as SessionRow | undefined

const sessionOfRow = (row: SessionRow, messages: ChatMessage[]): ChatSession => {
  const compaction = compactionOf(row)

  return {
    id: row.id,
    containerId: row.container_id,
    agentId: row.agent_id ?? null,
    title: row.title,
    titleAuto: row.title_auto === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    model: { providerId: row.provider_id, modelId: row.model_id },
    effort: row.effort,
    messages,
    todos: parseChatTodos(row.todos),
    ...(compaction ? { compaction } : {}),
  }
}

// `unfinished` is the run engine's own door: no other reader may see a still-arriving bubble
export const readChatSession = (
  id: string,
  options: { unfinished?: boolean } = {},
): ChatSession | undefined => {
  const db = chatDatabase()
  const sessionId = assertSessionId(id)
  const row = readSessionRow(sessionId)

  if (!row) {
    return undefined
  }

  const messages = db
    .prepare(
      `select ${messageColumns}
         from messages where session_id = ? and (finished = 1 or ? = 1) order by seq`,
    )
    .all(sessionId, options.unfinished === true ? 1 : 0) as MessageRow[]

  return sessionOfRow(
    row,
    messages.map(messageOf).filter((message) => !isBlank(message)),
  )
}

/** One conversation view: recent complete messages plus lightweight history for every message. */
export const readChatSessionView = (
  id: string,
): { session: ChatSession; history: ChatHistory } | undefined => {
  const db = chatDatabase()
  const sessionId = assertSessionId(id)
  const row = readSessionRow(sessionId)

  if (!row) {
    return undefined
  }

  const historyRows = db
    .prepare(
      `select id, seq, role, created_at, provider_id, model_id,
              input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              total_tokens, context_breakdown, usage_totals,
              case when role = 'user' then parts end as parts,
              case when role = 'user' then display end as display,
              length(parts) as parts_len,
              ${shownLengthSql} as shown_len
         from messages
        where session_id = ? and finished = 1 and ${visibleMessageCondition}
        order by seq`,
    )
    .all(sessionId) as HistoryRow[]
  const entries: ChatHistoryEntry[] = historyRows.map((entry) => {
    const usage = usageOf(entry)
    const parts = parseChatParts(entry.parts)

    return historyEntryOf({
      id: entry.id,
      seq: entry.seq,
      role: entry.role,
      content: textContentOf(parts ?? []),
      ...(entry.display ? { display: entry.display } : {}),
      createdAt: entry.created_at,
      ...(parts?.length ? { parts } : {}),
      ...(usage ? { usage } : {}),
      ...(entry.provider_id && entry.model_id
        ? { model: { providerId: entry.provider_id, modelId: entry.model_id } }
        : {}),
    })
  })
  const start = pageStartOf(
    historyRows,
    pageShownSizeOf,
    chatHistoryPageChars,
    pageRawSizeOf,
    chatHistoryPageRawChars,
  )
  const first = historyRows[start]
  const rows =
    first === undefined
      ? []
      : (db
          .prepare(
            `select ${messageColumns}
               from messages
              where session_id = ? and finished = 1 and seq >= ?
              order by seq`,
          )
          .all(sessionId, first.seq) as MessageRow[])
  const messages = rows.map(messageOf).filter((message) => !isBlank(message))

  return {
    session: sessionOfRow(row, messages),
    history: { hasEarlier: start > 0, entries },
  }
}

/** Tool calls across every finished message, read without parsing the parts in JavaScript. */
export const readChatToolCalls = (sessionId: string): number => {
  const row = chatDatabase()
    .prepare(
      `select coalesce(sum(
         (select count(*)
            from json_each(case when json_valid(m.parts) then m.parts else '[]' end)
           where json_extract(value, '$.type') = 'tool')
       ), 0) as count
         from messages m
        where m.session_id = ? and m.finished = 1`,
    )
    .get(assertSessionId(sessionId)) as { count: number }

  return Number(row.count)
}

/** Built rows with a large tool-heavy payload count only what they show on screen. */
const shownLengthSql = `
  case when role = 'assistant' and length(parts) > 16384 then
    (select coalesce(sum(
       case json_extract(p.value, '$.type')
         when 'text' then length(json_extract(p.value, '$.text'))
         when 'image' then ${imagePartChars}
         when 'output-image' then ${outputImagePartChars}
         else 0
       end), 0)
       from json_each(case when json_valid(parts) then parts else '[]' end) p)
  end`

type PageRow = {
  parts_len: number | null
  shown_len: number | null
}

type HistoryRow = MessageRow & PageRow

const pageShownSizeOf = (row: PageRow) => 128 + (row.shown_len ?? row.parts_len ?? 0)
const pageRawSizeOf = (row: PageRow) => row.parts_len ?? 0

/** The page of finished messages directly before `beforeSeq`, without reading older rows whole. */
export const readChatMessagesBefore = (sessionId: string, beforeSeq: number): ChatMessagePage => {
  const db = chatDatabase()
  const id = assertSessionId(sessionId)
  const older = db
    .prepare(
      `select seq, length(parts) as parts_len, ${shownLengthSql} as shown_len
         from messages
        where session_id = ? and finished = 1 and seq < ? and ${visibleMessageCondition}
        order by seq`,
    )
    .all(id, beforeSeq) as (PageRow & { seq: number })[]

  if (older.length === 0) {
    return { messages: [], hasEarlier: false }
  }

  const start = pageStartOf(
    older,
    pageShownSizeOf,
    chatHistoryPageChars,
    pageRawSizeOf,
    chatHistoryPageRawChars,
  )
  const rows = db
    .prepare(
      `select ${messageColumns}
         from messages
        where session_id = ? and finished = 1 and seq >= ? and seq < ?
        order by seq`,
    )
    .all(id, older[start]!.seq, beforeSeq) as MessageRow[]

  return {
    messages: rows.map(messageOf).filter((message) => !isBlank(message)),
    hasEarlier: start > 0,
  }
}

/** One finished message, for a caller that knows its id and not the whole conversation. */
export const readChatMessage = (sessionId: string, messageId: string): ChatMessage | undefined => {
  const row = chatDatabase()
    .prepare(
      `select ${messageColumns}
         from messages where session_id = ? and id = ? and finished = 1`,
    )
    .get(assertSessionId(sessionId), messageId) as MessageRow | undefined

  return row ? messageOf(row) : undefined
}

/** Just the flag, for a title write that must not land after a rename. */
export const readSessionTitleAuto = (id: string): boolean | undefined => {
  const row = chatDatabase()
    .prepare('select title_auto from sessions where id = ?')
    .get(assertSessionId(id)) as { title_auto: number } | undefined

  return row ? row.title_auto === 1 : undefined
}

const messageIdOfRun = (db: DatabaseSync, runId: string): string | undefined => {
  const row = db.prepare('select message_id from runs where id = ?').get(runId) as
    | { message_id: string }
    | undefined

  return row?.message_id
}

/** Its parts exist before the run ends, which is what a live window reads. */
export const replyMessageIdOf = (runId: string): string | undefined =>
  messageIdOfRun(chatDatabase(), runId)

/** How a picture reaches the screen and how the replay reads one back. */
export const readMessageImage = (messageId: string, partId: string): ChatImage | undefined => {
  const row = chatDatabase()
    .prepare('select mime_type, bytes from message_images where message_id = ? and part_id = ?')
    .get(messageId, partId) as { mime_type: string; bytes: Uint8Array } | undefined

  return row
    ? { mimeType: row.mime_type, data: Buffer.from(row.bytes).toString('base64') }
    : undefined
}

/** A row part names the picture; a live one carries it, so no read is needed before it reaches disk. */
export const readPartImage = (messageId: string, part: ChatPicture): ChatImage | undefined =>
  part.data === undefined
    ? readMessageImage(messageId, part.id)
    : { data: part.data, mimeType: part.mimeType }

export type StoredToolImages = {
  sessionId: string
  /** The tool that produced them, so a caller can tell an image tool from a screenshot. */
  name: string
  /** The call's own arguments, JSON: a regeneration re-runs them. */
  input: string
  images: readonly ChatPicture[]
}

/** The call that produced a reply's pictures, found by the part id it is stored under. */
export const readToolImages = (messageId: string, partId: string): StoredToolImages | undefined => {
  const row = chatDatabase()
    .prepare('select session_id, parts from messages where id = ?')
    .get(messageId) as { session_id: string; parts: string | null } | undefined
  const part = (parseChatParts(row?.parts ?? null) ?? []).find(
    (entry) => entry.type === 'tool' && entry.id === partId,
  )

  return row && part && part.type === 'tool'
    ? { sessionId: row.session_id, name: part.name, input: part.input, images: part.images ?? [] }
    : undefined
}

/** The transcript's copies of a call's pictures, pointed at the ids the regenerated ones carry. */
const imagesOfToolResult = (
  raw: string | null,
  partId: string,
  pictures: readonly ChatPicture[],
): string | null => {
  if (!raw) {
    return raw
  }

  let entries: unknown

  try {
    entries = JSON.parse(raw)
  } catch {
    return raw
  }

  if (!Array.isArray(entries)) {
    return raw
  }

  const blocks = pictures.map((picture) => ({
    type: 'image' as const,
    partId: picture.id,
    mimeType: picture.mimeType,
  }))

  return JSON.stringify(
    entries.map((entry) => {
      if (!isRecord(entry) || !isRecord(entry.message)) {
        return entry
      }

      const message = entry.message

      if (message.role !== 'toolResult' || message.toolCallId !== partId) {
        return entry
      }

      const content = Array.isArray(message.content)
        ? [
            ...message.content.filter((block) => !(isRecord(block) && block.type === 'image')),
            ...blocks,
          ]
        : message.content

      return {
        ...entry,
        message: { ...message, content },
        images: blocks.map((block) => block.partId),
      }
    }),
  )
}

/**
 * A regeneration replaces a call's whole set, so its pictures get new ids and both references — the
 * reply's part and the stored transcript — are rewritten here. An id an archived variant still names
 * keeps its bytes: a switch back to that variant has to find them. `known` is the same call read just
 * before, which saves the second lookup.
 */
export const replaceToolImages = (
  messageId: string,
  partId: string,
  images: readonly ChatImage[],
  known?: StoredToolImages,
): StoredToolImages | undefined =>
  transaction(() => {
    const found = known ?? readToolImages(messageId, partId)

    if (!found) {
      return undefined
    }

    const db = chatDatabase()
    const row = db.prepare('select parts, transcript from messages where id = ?').get(messageId) as
      | { parts: string | null; transcript: string | null }
      | undefined
    const pictures: ChatPicture[] = images.map((image) => ({
      id: randomUUID(),
      mimeType: image.mimeType,
      data: image.data,
    }))

    for (const picture of found.images) {
      const kept = db
        .prepare('select 1 from reply_variants where session_id = ? and snapshot like ? limit 1')
        .get(found.sessionId, `%${picture.id}%`)

      if (!kept) {
        db.prepare('delete from message_images where message_id = ? and part_id = ?').run(
          messageId,
          picture.id,
        )
      }
    }

    const nextParts = (parseChatParts(row?.parts ?? null) ?? []).map((part) =>
      part.type === 'tool' && part.id === partId ? { ...part, images: pictures } : part,
    )

    db.prepare('update messages set parts = ?, transcript = ? where id = ?').run(
      storeParts(db, messageId, nextParts, 'merge'),
      imagesOfToolResult(row?.transcript ?? null, partId, pictures),
      messageId,
    )

    return { ...found, images: pictures }
  })

type UsageColumns = Pick<MessageRow, 'usage_totals'>

const totalsOf = (row: UsageColumns): ChatUsageTotals =>
  parseChatUsageTotals(row.usage_totals) ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }

/**
 * Adds one billed call to a reply. The columns keep describing the conversation's last request; the
 * call lands in the totals, which is what a cost is computed from.
 */
export const addMessageUsage = (messageId: string, call: ChatUsageRequest): boolean =>
  transaction(() => {
    const db = chatDatabase()
    const row = db.prepare(`select usage_totals from messages where id = ?`).get(messageId) as
      | UsageColumns
      | undefined

    if (!row) {
      return false
    }

    const base = totalsOf(row)
    const totals: ChatUsageTotals = {
      ...base,
      input: base.input + call.input,
      cacheRead: base.cacheRead + call.cacheRead,
      cacheWrite: base.cacheWrite + call.cacheWrite,
      output: base.output + call.output,
      ...(call.imageOutput !== undefined
        ? { imageOutput: (base.imageOutput ?? 0) + call.imageOutput }
        : {}),
      requests: [...(base.requests ?? []), call],
    }

    db.prepare('update messages set usage_totals = ? where id = ?').run(
      JSON.stringify(totals),
      messageId,
    )

    return true
  })

// Most recent activity first. Archived ones stay listed so the renderer can offer a way back; drafts
// are not listed.
export const listChatSessions = (): ChatSessionRecord[] => {
  const rows = chatDatabase()
    .prepare(
      `select id, container_id, title, created_at, updated_at, archived_at, provider_id, model_id,
              run_status, unread
         from sessions
       order by updated_at desc, created_at desc, id`,
    )
    .all() as SummaryRow[]

  return rows.map(summaryOf)
}

export type ChatUsageRow = {
  id: string
  containerId: string
  archived: boolean
  createdAt: string
  updatedAt: string
  title: string
  model: ChatModelRef
  /** The reply's own timestamp: the day its usage was billed, not the day the conversation started. */
  usedAt: string
  /** The reply's own usage: its requests at the model that answered it. */
  values: Pick<ChatUsageTotals, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'requests'>
}

// Archived versions share the live reply's id. Select only usage metadata from their snapshots.
const usageRecords = (db: DatabaseSync, sessionId?: string) => {
  const scope = sessionId ? 'and m.session_id = $session' : ''
  const query = db.prepare(
    `with replies as (
       select m.id, m.session_id, m.seq, m.variant_index, m.provider_id, m.model_id,
              m.created_at as used_at, m.usage_totals
         from messages m
        where m.role = 'assistant' and m.finished = 1 ${scope}
          and m.usage_totals is not null
       union all
       select m.id, m.session_id, m.seq, v.variant_index,
              json_extract(v.snapshot, '$.providerId'), json_extract(v.snapshot, '$.modelId'),
              coalesce(json_extract(v.snapshot, '$.createdAt'), m.created_at),
              json_extract(v.snapshot, '$.usage.totals')
         from reply_variants v
         join messages p on p.id = v.prompt_id
         join messages m on m.session_id = p.session_id and m.seq = p.seq + 1
        where m.role = 'assistant' and json_valid(v.snapshot)
          and json_type(v.snapshot, '$.usage.totals') = 'object' ${scope}
     )
     select r.*, s.title, s.container_id, s.archived_at, s.created_at, s.updated_at,
            c.input, c.output, c.cache_read, c.cache_write, c.request_count
       from replies r
       join sessions s on s.id = r.session_id
       left join copied_usage c on c.message_id = r.id and c.variant_index = r.variant_index
      order by r.session_id, r.seq, r.variant_index`,
  )
  return query.all(sessionId ? { $session: sessionId } : {}) as (UsageColumns & {
    id: string
    variant_index: number
    session_id: string
    provider_id: string | null
    model_id: string | null
    used_at: string | null
    title: string
    container_id: string
    archived_at: string | null
    created_at: string
    updated_at: string
    input: number | null
    output: number | null
    cache_read: number | null
    cache_write: number | null
    request_count: number | null
  })[]
}

export const listChatUsageRows = (): ChatUsageRow[] => {
  const out: ChatUsageRow[] = []

  for (const row of usageRecords(chatDatabase())) {
    const totals = totalsOf(row)
    const values = {
      input: totals.input - (row.input ?? 0),
      output: totals.output - (row.output ?? 0),
      cacheRead: totals.cacheRead - (row.cache_read ?? 0),
      cacheWrite: totals.cacheWrite - (row.cache_write ?? 0),
      requests: totals.requests?.slice(row.request_count ?? 0),
    }

    if (
      row.request_count !== null &&
      !values.input &&
      !values.output &&
      !values.cacheRead &&
      !values.cacheWrite
    ) {
      continue
    }

    out.push({
      id: row.session_id,
      containerId: row.container_id,
      archived: row.archived_at !== null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      title: row.title,
      model: { providerId: row.provider_id ?? '', modelId: row.model_id ?? '' },
      usedAt: row.used_at || row.created_at,
      values,
    })
  }

  return out
}

/** The guard keeps opening an already-read conversation from committing, which is the common case. */
export const markSessionRead = (id: string) =>
  chatDatabase()
    .prepare('update sessions set unread = 0 where id = ? and unread <> 0')
    .run(assertSessionId(id))

export const archiveChatSession = (id: string, archived: boolean) => {
  chatDatabase()
    .prepare('update sessions set archived_at = ? where id = ?')
    .run(archived ? new Date().toISOString() : null, assertSessionId(id))
}

/** Only a message makes a conversation newer, so the model swap leaves `updated_at` alone. */
export const updateSessionModel = (id: string, model: ChatModelRef) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(id)

    ensureSessionIdle(db, sessionId)
    db.prepare('update sessions set model_id = ?, provider_id = ? where id = ?').run(
      model.modelId,
      model.providerId,
      sessionId,
    )
  })

export const updateSessionEffort = (id: string, effort: ChatEffortLevel) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(id)

    ensureSessionIdle(db, sessionId)
    db.prepare('update sessions set effort = ? where id = ?').run(effort, sessionId)
  })

/** Replaced whole on every call; like the model and the effort, it leaves the list order alone. */
export const updateSessionTodos = (id: string, todos: readonly ChatTodo[]) => {
  chatDatabase()
    .prepare('update sessions set todos = ? where id = ?')
    .run(todos.length ? JSON.stringify(todos) : null, assertSessionId(id))
}

/** Null for a conversation that never ran, which lets the next run build and store it. */
export const readSessionSystemPrompt = (id: string): string | null => {
  const row = chatDatabase()
    .prepare('select system_prompt from sessions where id = ?')
    .get(assertSessionId(id)) as { system_prompt: string | null } | undefined

  return row?.system_prompt ?? null
}

/** Read apart from `readChatSession`: it is what the model is sent, not what the conversation shows. */
export const readSessionTranscript = (sessionId: string): Map<string, string | null> => {
  const rows = chatDatabase()
    .prepare('select id, transcript from messages where session_id = ?')
    .all(assertSessionId(sessionId)) as { id: string; transcript: string | null }[]

  return new Map(rows.map((row) => [row.id, row.transcript]))
}

export const readSessionPromptStamp = (id: string): string | null => {
  const row = chatDatabase()
    .prepare('select prompt_stamp from sessions where id = ?')
    .get(assertSessionId(id)) as { prompt_stamp: string | null } | undefined

  return row?.prompt_stamp ?? null
}

/**
 * Only legal while the conversation has no run in flight. The one invalidation entry for frozen
 * context: any write that changes what the frozen columns were built from (agent switch, container
 * move) must call this in the same transaction, or the next run replays a stale prefix silently.
 * Model/effort swaps deliberately do not call it — they do not change the tool snapshot, and the
 * prompt stamp already rebuilds a stale system prompt.
 */
export const clearSessionFrozenContext = (id: string) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(id)

    ensureSessionIdle(db, sessionId)
    db.prepare(
      `update sessions
          set system_prompt = null, tool_names = null, prompt_stamp = null, agent_tools = null
        where id = ?`,
    ).run(sessionId)
  })

/** Only the prompt depends on the folder, so the tool list is kept. */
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

const parseToolNames = (raw: string | null): string[] | null => {
  if (!raw) {
    return null
  }

  try {
    const parsed: unknown = JSON.parse(raw)

    return Array.isArray(parsed)
      ? parsed.filter((name): name is string => typeof name === 'string')
      : null
  } catch {
    return null
  }
}

/** Null when the conversation never ran, which lets the next run decide them; later turns replay this list. */
export const readSessionToolNames = (id: string): string[] | null => {
  const row = chatDatabase()
    .prepare('select tool_names from sessions where id = ?')
    .get(assertSessionId(id)) as { tool_names: string | null } | undefined

  return parseToolNames(row?.tool_names ?? null)
}

/**
 * The frozen prompt columns without loading the conversation; undefined when the session is gone, so a
 * stored null prompt stays distinct from a missing session.
 */
export const readSessionPromptParts = (
  id: string,
): { systemPrompt: string | null; toolNames: string[] | null } | undefined => {
  const row = chatDatabase()
    .prepare('select system_prompt, tool_names from sessions where id = ?')
    .get(assertSessionId(id)) as
    | { system_prompt: string | null; tool_names: string | null }
    | undefined

  return row
    ? { systemPrompt: row.system_prompt, toolNames: parseToolNames(row.tool_names) }
    : undefined
}

export const updateSessionToolNames = (id: string, names: readonly string[]) => {
  chatDatabase()
    .prepare('update sessions set tool_names = ? where id = ?')
    .run(JSON.stringify(names), assertSessionId(id))
}

/** Null for a plain workspace and for an agent conversation that never ran: both use the live toggles. */
export const readSessionAgentTools = (id: string): AgentToolSnapshot | null => {
  const row = chatDatabase()
    .prepare('select agent_tools from sessions where id = ?')
    .get(assertSessionId(id)) as { agent_tools: string | null } | undefined

  if (!row?.agent_tools) {
    return null
  }

  try {
    return parseAgentToolSnapshot(JSON.parse(row.agent_tools))
  } catch {
    return null
  }
}

export const updateSessionAgentTools = (id: string, snapshot: AgentToolSnapshot) => {
  chatDatabase()
    .prepare('update sessions set agent_tools = ? where id = ?')
    .run(JSON.stringify(snapshot), assertSessionId(id))
}

/** Forward-only, so two callers that read the old point cannot leave the newer summary with the older seq. */
export const updateSessionCompaction = (id: string, compaction: ChatContextCompaction): boolean => {
  const result = chatDatabase()
    .prepare(
      `update sessions
          set context_summary = ?, context_compacted_seq = ?, context_compacted_at = ?,
              context_estimated_tokens = ?
        where id = ? and (context_compacted_seq is null or context_compacted_seq < ?)`,
    )
    .run(
      JSON.stringify(compaction.segments),
      compaction.compactedSeq,
      compaction.compactedAt,
      compaction.estimatedTokens,
      assertSessionId(id),
      compaction.compactedSeq,
    )

  return Number(result.changes) > 0
}

/**
 * The last seq the replay replaces; 0 prunes nothing. Stored rather than recomputed: moving it would
 * change bytes mid-prefix and end the provider's cache.
 */
export const readSessionPruneBefore = (id: string): number => {
  const row = chatDatabase()
    .prepare('select prune_before_seq from sessions where id = ?')
    .get(assertSessionId(id)) as { prune_before_seq: number | null } | undefined

  return row?.prune_before_seq ?? 0
}

/** Forward only: a smaller boundary would un-prune bytes. */
export const updateSessionPruneBefore = (id: string, seq: number) => {
  chatDatabase()
    .prepare(
      `update sessions set prune_before_seq = ?
        where id = ? and (prune_before_seq is null or prune_before_seq < ?)`,
    )
    .run(seq, assertSessionId(id), seq)
}

export const renameChatSession = (id: string, title: string): ChatSession => {
  const session = readChatSession(id)

  if (!session) {
    throw new AppError('chat.notFound')
  }

  chatDatabase()
    .prepare('update sessions set title = ?, title_auto = 0 where id = ?')
    .run(title, session.id)

  return { ...session, title, titleAuto: false }
}

/** Replaces a generated title; `false` once a rename or a hook claimed the title. */
export const autoTitleChatSession = (id: string, title: string): boolean => {
  const result = chatDatabase()
    .prepare('update sessions set title = ?, title_auto = 0 where id = ? and title_auto = 1')
    .run(title, assertSessionId(id))

  return Number(result.changes) > 0
}

export const deleteChatSession = (id: string, owner: string) => {
  const sessionId = assertSessionId(id)

  transaction(() => {
    const db = chatDatabase()
    const now = Date.now()
    const open = openRunOf(db, sessionId)

    // The caller aborted its own run before deleting; another process's live turn owns what is deleted
    if (open && open.owner !== owner && instanceAlive(db, open.owner, now)) {
      throw new AppError('chat.busy')
    }

    // Unsent text has no foreign key to the session; messages and runs follow `on delete cascade`.
    db.prepare('delete from drafts where id = ?').run(sessionId)
    db.prepare('delete from sessions where id = ?').run(sessionId)
  })

  // The pictures of that unsent text are files, which no foreign key reaches
  forgetDraftImages(sessionId)
}

const draftColumns = 'id, container_id, agent_id, model, html, created_at, updated_at'

export const readChatDraft = (id: string): ChatDraft | undefined =>
  draftOf(
    chatDatabase()
      .prepare(`select ${draftColumns} from drafts where id = ?`)
      .get(assertSessionId(id)) as DraftRow | undefined,
  )

/** An empty box with no agent picked drops the row. */
export const saveChatDraft = (
  id: string,
  html: string,
  containerId: string,
  agentId: string | null = null,
  model: ChatModelRef | null = null,
) => {
  const db = chatDatabase()
  const sessionId = assertSessionId(id)

  if (!html && !agentId) {
    db.prepare('delete from drafts where id = ?').run(sessionId)

    return
  }

  const now = new Date().toISOString()

  db.prepare(
    `insert into drafts (id, container_id, agent_id, model, html, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?)
     on conflict (id) do update
       set container_id = excluded.container_id,
           agent_id = excluded.agent_id, model = excluded.model, html = excluded.html,
           updated_at = excluded.updated_at`,
  ).run(
    sessionId,
    liveContainerId(db, containerId),
    agentId,
    model ? modelValueOf(model) : null,
    html,
    now,
    now,
  )
}

/** Nothing else cleans these up: a conversation deletes its draft on its first message. */
export const pruneChatDrafts = () => {
  const db = chatDatabase()
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000
  db.prepare('delete from drafts where updated_at < ?').run(new Date(cutoff).toISOString())

  const active = db.prepare('select id from drafts').all() as { id: string }[]
  pruneDraftImages(cutoff, new Set(active.map((row) => row.id)))
}

type BeginRunInput = {
  sessionId: string
  runId: string
  /** Instance id of the process that owns the lease until it ends. */
  owner: string
  /** Generated before the request starts, so recovery and retries cannot create a duplicate reply. */
  replyId: string
  /** May be empty: a prompt that carries images needs no words. */
  prompt: string
  display?: string
  images?: readonly ChatImage[]
}

const partsOfImages = (images: readonly ChatImage[] | undefined): ChatPart[] =>
  (images ?? []).map((image) => ({
    id: randomUUID(),
    type: 'image' as const,
    data: image.data,
    mimeType: image.mimeType,
    ...(image.name ? { name: image.name } : {}),
  }))

/**
 * Opened empty when the run starts, so the run only appends to a row already there and a request rebuilt
 * mid-turn needs no splice.
 */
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

const insertRunLease = (
  db: DatabaseSync,
  input: { runId: string; sessionId: string; messageId: string; owner: string },
  now = new Date().toISOString(),
) => {
  db.prepare(
    'insert into runs (id, session_id, message_id, owner, started_at) values (?, ?, ?, ?, ?)',
  ).run(input.runId, input.sessionId, input.messageId, input.owner, now)
}

/** The user message and the run lease land together, so a lease never refers to an unsaved message. */
const beginRunIn = (db: DatabaseSync, input: BeginRunInput) => {
  const sessionId = assertSessionId(input.sessionId)
  const session = db.prepare('select title from sessions where id = ?').get(sessionId) as
    | { title: string }
    | undefined

  if (!session) {
    throw new AppError('chat.notFound')
  }

  ensureSessionIdle(db, sessionId)

  const now = new Date().toISOString()
  const prompt = input.prompt.trim()
  const provisional = !session.title
  const title = session.title || titleFromPrompt(prompt)

  insertMessage(db, {
    id: randomUUID(),
    sessionId,
    role: 'user',
    text: prompt,
    ...(input.display ? { display: input.display } : {}),
    createdAt: now,
    ...(input.images?.length ? { parts: partsOfImages(input.images) } : {}),
  })

  // A new message also means the user read whatever was there before it. A title written from this
  // first prompt stays replaceable; one the user or a hook chose does not.
  db.prepare(
    `update sessions
        set title = ?, title_auto = case when ? = 1 then 1 else title_auto end,
            updated_at = ?, archived_at = null, unread = 0
      where id = ?`,
  ).run(title, provisional && title ? 1 : 0, now, sessionId)

  insertRunLease(
    db,
    { runId: input.runId, sessionId, messageId: input.replyId, owner: input.owner },
    now,
  )

  openReply(db, { id: input.replyId, sessionId, createdAt: now })

  return { title }
}

export const beginRun = (input: BeginRunInput) =>
  transaction(() => beginRunIn(chatDatabase(), input))

// --- regenerate and edit -------------------------------------------------------------------------

const clearCompactionSummary = (
  db: DatabaseSync,
  sessionId: string,
  filter: string,
  params: readonly (string | number)[],
) =>
  db
    .prepare(
      `update sessions set context_summary = null, context_compacted_seq = null,
        context_compacted_at = null, context_estimated_tokens = null
      where id = ? and context_compacted_seq is not null and ${filter}`,
    )
    .run(sessionId, ...params)

/** Drops a summary covering messages the cut removed: the model would read a summary of what it cannot see. */
const dropStaleCompaction = (db: DatabaseSync, sessionId: string) =>
  clearCompactionSummary(
    db,
    sessionId,
    'context_compacted_seq > (select coalesce(max(seq), 0) from messages where session_id = ?)',
    [sessionId],
  )

/**
 * Drops a summary that ends at or above `seq`, whose text is no longer what the row holds; one ending
 * above the message describes a prefix the change never touched.
 */
const dropCompactionCovering = (db: DatabaseSync, sessionId: string, seq: number) =>
  clearCompactionSummary(db, sessionId, 'context_compacted_seq >= ?', [seq])

/** Keeps the prune boundary inside what a cut left behind. */
const clampPruneBefore = (db: DatabaseSync, sessionId: string, seq: number) => {
  const boundary = Math.max(0, seq)

  db.prepare(
    `update sessions set prune_before_seq = ?
      where id = ? and prune_before_seq is not null and prune_before_seq > ?`,
  ).run(boundary, sessionId, boundary)
}

const touchSession = (db: DatabaseSync, sessionId: string) => {
  db.prepare('update sessions set updated_at = ?, archived_at = null, unread = 0 where id = ?').run(
    new Date().toISOString(),
    sessionId,
  )
}

const openRunLease = (
  db: DatabaseSync,
  input: { sessionId: string; runId: string; replyId: string; owner: string },
) => {
  const now = new Date().toISOString()

  insertRunLease(
    db,
    {
      runId: input.runId,
      sessionId: input.sessionId,
      messageId: input.replyId,
      owner: input.owner,
    },
    now,
  )

  openReply(db, { id: input.replyId, sessionId: input.sessionId, createdAt: now })
}

// --- duplicate and fork --------------------------------------------------------------------------

type DuplicateSessionInput = {
  sourceId: string
  /** Fresh id for the copy, generated before the transaction starts. */
  newId: string
  /** Copy only messages up to this seq (fork); omitted copies the whole conversation. */
  untilSeq?: number
}

export type DuplicateSessionResult = {
  id: string
  /** Copy message id → the message it was copied from, so a view can keep its rows in place. */
  origins: ReadonlyMap<string, string>
}

/** Messages get fresh ids (the primary key is global); a compaction point survives only if the copy owns it. */
export const duplicateSession = (input: DuplicateSessionInput): DuplicateSessionResult =>
  transaction(() => {
    const db = chatDatabase()
    const sourceId = assertSessionId(input.sourceId)
    const source = db.prepare('select * from sessions where id = ?').get(sourceId) as
      | (SessionRow & { run_status: string | null; unread: number; archived_at: string | null })
      | undefined

    if (!source) {
      throw new AppError('chat.notFound')
    }

    const untilSeq = input.untilSeq ?? Number.MAX_SAFE_INTEGER
    const now = new Date().toISOString()
    const title = source.title ? `forked · ${source.title}` : source.title
    // A fork keeps the segments whose range it copied; the rest folded messages it does not have
    const keptSegments = (compactionOf(source)?.segments ?? []).filter(
      (segment) => segment.coveredSeq <= untilSeq,
    )
    const keptSeq = keptSegments.at(-1)?.coveredSeq ?? null

    db.prepare(
      `insert into sessions (${sessionsColumns})
       values (?, ?, 0, ?, ?, null, null, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.newId,
      title,
      now,
      now,
      source.provider_id,
      source.model_id,
      source.effort,
      source.container_id,
      source.agent_id,
      source.todos,
      source.system_prompt,
      source.prompt_stamp,
      source.tool_names,
      source.agent_tools,
      keptSegments.length ? JSON.stringify(keptSegments) : null,
      keptSeq,
      keptSegments.at(-1)?.createdAt ?? null,
      // The estimate described the source; the fork's own rows replace it as soon as one lands
      keptSegments.length ? source.context_estimated_tokens : null,
      // The fork replays the same messages, so a pruned prefix stays pruned — up to what it kept
      source.prune_before_seq === null ? null : Math.min(source.prune_before_seq, untilSeq),
    )

    const rows = db
      .prepare(
        'select * from messages where session_id = ? and seq <= ? and finished = 1 order by seq',
      )
      .all(sourceId, untilSeq) as MessageRow[]
    const insert = db.prepare(
      `insert into messages (${messagesColumns})
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    // The copy keeps the part ids its parts JSON names, so only the message id has to change
    const copyImages = db.prepare(
      `insert into message_images (message_id, part_id, mime_type, bytes)
       select ?, part_id, mime_type, bytes from message_images where message_id = ?`,
    )
    // A variant names the prompt it answers, so the copy's snapshots have to point at copied rows
    const copied = new Map<string, string>()
    const origins = new Map<string, string>()

    for (const row of rows) {
      const copyId = randomUUID()

      copied.set(row.id, copyId)
      origins.set(copyId, row.id)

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
        row.response_ms,
        row.ttft_ms,
        1,
        row.variant_index,
        row.variant_count,
        row.transcript,
        row.display,
      )
      copyImages.run(copyId, row.id)
    }

    const variants = db
      .prepare('select * from reply_variants where session_id = ?')
      .all(sourceId) as {
      prompt_id: string
      variant_index: number
      variant_count: number
      archived_at: string
      snapshot: string
    }[]
    const insertVariant = db.prepare(
      `insert into reply_variants
         (session_id, prompt_id, variant_index, variant_count, archived_at, snapshot)
       values (?, ?, ?, ?, ?, ?)`,
    )

    for (const variant of variants) {
      const promptId = copied.get(variant.prompt_id)

      if (promptId) {
        insertVariant.run(
          input.newId,
          promptId,
          variant.variant_index,
          variant.variant_count,
          variant.archived_at,
          variant.snapshot,
        )
      }
    }

    const inherit = db.prepare(
      `insert into copied_usage
         (message_id, variant_index, input, output, cache_read, cache_write, request_count)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const row of usageRecords(db, input.newId)) {
      const totals = totalsOf(row)
      inherit.run(
        row.id,
        row.variant_index,
        totals.input,
        totals.output,
        totals.cacheRead,
        totals.cacheWrite,
        totals.requests?.length ?? 0,
      )
    }

    return { id: input.newId, origins }
  })

type ReplySnapshot = {
  createdAt: string
  variantCount: number
  providerId?: string
  modelId?: string
  parts?: ChatPart[]
  /** An archived answer comes back with the history it had. */
  transcript?: string
  error?: string
  interrupted?: boolean
  stopped?: boolean
  usage?: ChatUsage
  durationMs?: number
  responseMs?: number
  ttftMs?: number
}

/** One conversation as a file; ids are left behind, seq is kept so variants can name their prompt. */
export type ChatArchive = {
  format: 'pilot.chat'
  version: 1
  exportedAt: string
  session: {
    title: string
    providerId: string
    modelId: string
    effort: ChatEffortLevel
    /** Absent in files written before the agent mode was stored. */
    agentId?: string
    agentTools?: string
    todos?: ChatTodo[]
    systemPrompt?: string
    promptStamp?: string
    toolNames?: string
  }
  messages: {
    seq: number
    role: ChatRole
    providerId?: string
    modelId?: string
    parts: ChatPart[]
    /** Absent from a file written before it was stored. */
    transcript?: string
    display?: string
    createdAt: string
    error?: string
    interrupted?: boolean
    stopped?: boolean
    usage?: ChatUsage
    durationMs?: number
    responseMs?: number
    ttftMs?: number
    variantIndex: number
    variantCount: number
  }[]
  variants: {
    promptSeq: number
    variantIndex: number
    variantCount: number
    archivedAt: string
    snapshot: ReplySnapshot
  }[]
}

/** The bytes of every picture in a conversation, keyed by the part that names them. */
type ArchiveImage = { mimeType: string; data: string }

const archiveImagesOf = (db: DatabaseSync, sessionId: string) => {
  const rows = db
    .prepare(
      `select message_id, part_id, mime_type, bytes from message_images
       where message_id in (select id from messages where session_id = ?)`,
    )
    .all(sessionId) as {
    message_id: string
    part_id: string
    mime_type: string
    bytes: Uint8Array
  }[]
  const byMessage = new Map<string, Map<string, ArchiveImage>>()

  for (const row of rows) {
    let map = byMessage.get(row.message_id)

    if (!map) {
      map = new Map()
      byMessage.set(row.message_id, map)
    }

    map.set(row.part_id, {
      mimeType: row.mime_type,
      data: Buffer.from(row.bytes).toString('base64'),
    })
  }

  return byMessage
}

/** Puts the bytes back into the parts that reference them, since stored parts keep only the ids. */
const attachImages = (
  parts: readonly ChatPart[],
  images: ReadonlyMap<string, ArchiveImage> | undefined,
): ChatPart[] => {
  if (!images?.size) {
    return [...parts]
  }

  return parts.map((part) => {
    if (part.type === 'tool') {
      if (!part.images?.length) {
        return part
      }

      return {
        ...part,
        images: part.images.map((image) => {
          const stored = images.get(image.id)

          return stored && image.data === undefined
            ? { ...image, data: stored.data, mimeType: image.mimeType || stored.mimeType }
            : image
        }),
      }
    }

    if ((part.type === 'image' || part.type === 'output-image') && part.data === undefined) {
      const stored = images.get(part.id)

      return stored ? { ...part, data: stored.data } : part
    }

    return part
  })
}

/**
 * ids are dropped and seq kept so a variant can still name its prompt. Picture bytes travel inside the
 * parts that reference them.
 */
export const exportChatSession = (sessionId: string): ChatArchive => {
  const db = chatDatabase()
  const id = assertSessionId(sessionId)
  const session = db.prepare('select * from sessions where id = ?').get(id) as
    | SessionRow
    | undefined

  if (!session) {
    throw new AppError('chat.notFound')
  }

  const rows = db
    .prepare('select * from messages where session_id = ? order by seq')
    .all(id) as MessageRow[]
  const images = archiveImagesOf(db, id)
  const prompts = new Map(rows.map((row) => [row.id, row]))

  const messages = rows.map((row) => {
    const usage = usageOf(row)

    return {
      seq: row.seq,
      role: row.role,
      ...(row.provider_id ? { providerId: row.provider_id } : {}),
      ...(row.model_id ? { modelId: row.model_id } : {}),
      parts: attachImages(parseChatParts(row.parts) ?? [], images.get(row.id)),
      ...(row.transcript ? { transcript: row.transcript } : {}),
      ...(row.display ? { display: row.display } : {}),
      createdAt: row.created_at,
      ...(row.error ? { error: row.error } : {}),
      ...(row.interrupted ? { interrupted: true } : {}),
      ...(row.stopped ? { stopped: true } : {}),
      ...(usage ? { usage } : {}),
      ...(typeof row.duration_ms === 'number' ? { durationMs: row.duration_ms } : {}),
      ...(typeof row.response_ms === 'number' ? { responseMs: row.response_ms } : {}),
      ...(typeof row.ttft_ms === 'number' ? { ttftMs: row.ttft_ms } : {}),
      variantIndex: row.variant_index,
      variantCount: row.variant_count,
    }
  })

  const stored = db.prepare('select * from reply_variants where session_id = ?').all(id) as {
    prompt_id: string
    variant_index: number
    variant_count: number
    archived_at: string
    snapshot: string
  }[]
  const variants: ChatArchive['variants'] = []

  for (const row of stored) {
    const prompt = prompts.get(row.prompt_id)
    const snapshot = parseSnapshot(row.snapshot)

    if (!prompt || !snapshot) {
      continue
    }

    // A snapshot's pictures live under the reply row it was taken from
    const reply = rows.find((item) => item.seq > prompt.seq && item.role === 'assistant')

    if (reply && snapshot.parts) {
      snapshot.parts = attachImages(snapshot.parts, images.get(reply.id))
    }

    variants.push({
      promptSeq: prompt.seq,
      variantIndex: row.variant_index,
      variantCount: row.variant_count,
      archivedAt: row.archived_at,
      snapshot,
    })
  }

  const todos = parseChatTodos(session.todos)

  return {
    format: 'pilot.chat',
    version: 1,
    exportedAt: new Date().toISOString(),
    session: {
      title: session.title,
      providerId: session.provider_id,
      modelId: session.model_id,
      effort: session.effort,
      ...(session.agent_id ? { agentId: session.agent_id } : {}),
      ...(session.agent_tools ? { agentTools: session.agent_tools } : {}),
      ...(todos?.length ? { todos } : {}),
      ...(session.system_prompt ? { systemPrompt: session.system_prompt } : {}),
      ...(session.prompt_stamp ? { promptStamp: session.prompt_stamp } : {}),
      ...(session.tool_names ? { toolNames: session.tool_names } : {}),
    },
    messages,
    variants,
  }
}

/** Every id is fresh and the variants' prompt seqs are remapped. */
export const importChatSession = (archive: ChatArchive, fallbackTitle: string): string =>
  transaction(() => {
    const db = chatDatabase()
    const id = randomUUID()
    const now = new Date().toISOString()
    const title = archive.session.title.trim() || fallbackTitle

    db.prepare(
      `insert into sessions
         (id, container_id, title, title_auto, created_at, updated_at, archived_at, run_status,
          unread, provider_id, model_id, effort, agent_id, agent_tools, todos, system_prompt,
          prompt_stamp, tool_names, context_summary, context_compacted_seq, context_compacted_at,
          context_estimated_tokens)
       values (?, ?, ?, 0, ?, ?, null, null, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               null, null, null, null)`,
    ).run(
      id,
      defaultChatContainerId,
      title,
      now,
      now,
      archive.session.providerId,
      archive.session.modelId,
      archive.session.effort,
      archive.session.agentId ?? null,
      archive.session.agentTools ?? null,
      archive.session.todos ? JSON.stringify(archive.session.todos) : null,
      archive.session.systemPrompt ?? null,
      archive.session.promptStamp ?? null,
      archive.session.toolNames ?? null,
    )

    const bySeq = new Map<number, string>()

    for (const message of archive.messages) {
      const messageId = randomUUID()
      bySeq.set(message.seq, messageId)

      insertMessage(db, {
        id: messageId,
        sessionId: id,
        role: message.role,
        text: '',
        createdAt: message.createdAt || now,
        parts: message.parts,
        ...(message.transcript ? { transcript: message.transcript } : {}),
        ...(message.display ? { display: message.display } : {}),
        ...(message.error ? { error: message.error } : {}),
        ...(message.interrupted ? { interrupted: true } : {}),
        ...(message.stopped ? { stopped: true } : {}),
        ...(message.usage ? { usage: message.usage } : {}),
        ...(message.providerId && message.modelId
          ? { model: { providerId: message.providerId, modelId: message.modelId } }
          : {}),
        ...(typeof message.durationMs === 'number' ? { durationMs: message.durationMs } : {}),
        ...(typeof message.responseMs === 'number' ? { responseMs: message.responseMs } : {}),
        ...(typeof message.ttftMs === 'number' ? { ttftMs: message.ttftMs } : {}),
        variantIndex: Math.max(0, message.variantIndex),
        variantCount: Math.max(1, message.variantCount),
      })
    }

    const insertVariant = db.prepare(
      `insert into reply_variants
         (session_id, prompt_id, variant_index, variant_count, archived_at, snapshot)
       values (?, ?, ?, ?, ?, ?)`,
    )

    for (const variant of archive.variants) {
      const promptId = bySeq.get(variant.promptSeq)

      if (promptId) {
        insertVariant.run(
          id,
          promptId,
          Math.max(0, variant.variantIndex),
          Math.max(1, variant.variantCount),
          variant.archivedAt,
          JSON.stringify(variant.snapshot),
        )
      }
    }

    return id
  })

const parseSnapshot = (text: string): ReplySnapshot | undefined => {
  try {
    const value = JSON.parse(text) as Partial<ReplySnapshot>

    if (typeof value?.createdAt !== 'string') {
      return undefined
    }

    return {
      createdAt: value.createdAt,
      variantCount: typeof value.variantCount === 'number' ? value.variantCount : 1,
      ...(typeof value.providerId === 'string' ? { providerId: value.providerId } : {}),
      ...(typeof value.modelId === 'string' ? { modelId: value.modelId } : {}),
      ...(Array.isArray(value.parts) ? { parts: value.parts as ChatPart[] } : {}),
      ...(typeof value.transcript === 'string' ? { transcript: value.transcript } : {}),
      ...(typeof value.error === 'string' ? { error: value.error } : {}),
      ...(value.interrupted ? { interrupted: true } : {}),
      ...(value.stopped ? { stopped: true } : {}),
      ...(value.usage && typeof value.usage === 'object'
        ? { usage: value.usage as ChatUsage }
        : {}),
      ...(typeof value.durationMs === 'number' ? { durationMs: value.durationMs } : {}),
      ...(typeof value.responseMs === 'number' ? { responseMs: value.responseMs } : {}),
      ...(typeof value.ttftMs === 'number' ? { ttftMs: value.ttftMs } : {}),
    }
  } catch {
    return undefined
  }
}

/** The prompt a reply answers: the nearest user row above it, which survives a regenerate. */
const promptIdOf = (db: DatabaseSync, sessionId: string, seq: number) => {
  const row = db
    .prepare(
      `select id from messages where session_id = ? and seq < ? and role = 'user'
       order by seq desc limit 1`,
    )
    .get(sessionId, seq) as { id: string } | undefined

  return row?.id
}

const snapshotOf = (row: MessageRow): ReplySnapshot => {
  const usage = usageOf(row)

  return {
    createdAt: row.created_at,
    variantCount: row.variant_count,
    ...(row.provider_id ? { providerId: row.provider_id } : {}),
    ...(row.model_id ? { modelId: row.model_id } : {}),
    ...(row.parts ? { parts: parseChatParts(row.parts) ?? [] } : {}),
    ...(row.transcript ? { transcript: row.transcript } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.interrupted ? { interrupted: true } : {}),
    ...(row.stopped ? { stopped: true } : {}),
    ...(usage ? { usage } : {}),
    ...(typeof row.duration_ms === 'number' ? { durationMs: row.duration_ms } : {}),
    ...(typeof row.response_ms === 'number' ? { responseMs: row.response_ms } : {}),
    ...(typeof row.ttft_ms === 'number' ? { ttftMs: row.ttft_ms } : {}),
  }
}

/** An empty answer is not worth a snapshot: nothing to go back to, and it would render as a broken version. */
const archiveReply = (db: DatabaseSync, sessionId: string, promptId: string, row: MessageRow) => {
  if (!row.parts && !row.error && !row.stopped && !row.interrupted) {
    return
  }

  db.prepare(
    `insert into reply_variants
       (session_id, prompt_id, variant_index, variant_count, archived_at, snapshot)
     values (?, ?, ?, ?, ?, ?)
     on conflict (session_id, prompt_id, variant_index) do update set
       variant_count = excluded.variant_count,
       archived_at = excluded.archived_at,
       snapshot = excluded.snapshot`,
  ).run(
    sessionId,
    promptId,
    row.variant_index,
    row.variant_count,
    new Date().toISOString(),
    JSON.stringify(snapshotOf(row)),
  )
}

/** Its picture rows are kept, hence `merge`. */
const applySnapshot = (db: DatabaseSync, messageId: string, snapshot: ReplySnapshot) => {
  const usage = snapshot.usage

  db.prepare(
    `update messages set parts = ?, transcript = ?, provider_id = ?, model_id = ?, error = ?,
         interrupted = ?, stopped = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?,
         cache_write_tokens = ?, total_tokens = ?, context_breakdown = ?, usage_totals = ?,
         duration_ms = ?, response_ms = ?, ttft_ms = ?, created_at = ?, finished = 1
       where id = ?`,
  ).run(
    storeParts(db, messageId, snapshot.parts ?? [], 'merge'),
    snapshot.transcript ?? null,
    snapshot.providerId ?? null,
    snapshot.modelId ?? null,
    snapshot.error ?? null,
    snapshot.interrupted ? 1 : 0,
    snapshot.stopped ? 1 : 0,
    usage?.input ?? null,
    usage?.output ?? null,
    usage?.cacheRead ?? null,
    usage?.cacheWrite ?? null,
    usage?.totalTokens ?? null,
    usage?.context ? JSON.stringify(usage.context) : null,
    usage?.totals ? JSON.stringify(usage.totals) : null,
    snapshot.durationMs ?? null,
    snapshot.responseMs ?? null,
    snapshot.ttftMs ?? null,
    snapshot.createdAt,
    messageId,
  )
}

const setMessageVariant = (
  db: DatabaseSync,
  messageId: string,
  variantIndex: number,
  variantCount: number,
) =>
  db
    .prepare('update messages set variant_index = ?, variant_count = ? where id = ?')
    .run(variantIndex, variantCount, messageId)

const removeArchivedVariant = (
  db: DatabaseSync,
  sessionId: string,
  promptId: string,
  variantIndex: number,
) =>
  db
    .prepare(
      'delete from reply_variants where session_id = ? and prompt_id = ? and variant_index = ?',
    )
    .run(sessionId, promptId, variantIndex)

const restoreArchivedReply = (db: DatabaseSync, run: RunRow) => {
  const row = db
    .prepare('select id, seq from messages where id = ? and session_id = ?')
    .get(run.message_id, run.session_id) as { id: string; seq: number } | undefined

  if (!row) {
    return false
  }

  const promptId = promptIdOf(db, run.session_id, row.seq)

  if (!promptId) {
    return false
  }

  const archived = db
    .prepare(
      `select variant_index, snapshot from reply_variants
       where session_id = ? and prompt_id = ? order by archived_at desc limit 1`,
    )
    .get(run.session_id, promptId) as { variant_index: number; snapshot: string } | undefined
  const snapshot = archived ? parseSnapshot(archived.snapshot) : undefined

  if (!archived || !snapshot) {
    return false
  }

  applySnapshot(db, row.id, snapshot)
  setMessageVariant(db, row.id, archived.variant_index, snapshot.variantCount)
  removeArchivedVariant(db, run.session_id, promptId, archived.variant_index)

  return true
}

/** The row is reused, so its pictures, seq and checkpoints stay put and the new answer is the next version. */
export const beginRegenerateRun = (input: { sessionId: string; runId: string; owner: string }) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)

    const last = db
      .prepare('select * from messages where session_id = ? order by seq desc limit 1')
      .get(sessionId) as MessageRow | undefined

    if (!last || last.role !== 'assistant') {
      throw new AppError('chat.regenerateMissingReply')
    }

    const promptId = promptIdOf(db, sessionId, last.seq)

    if (promptId) {
      archiveReply(db, sessionId, promptId, last)
    }

    const index = last.variant_count
    const count = index + 1
    const now = new Date().toISOString()

    db.prepare(
      `update messages set parts = null, transcript = null, error = null, interrupted = 0,
           stopped = 0, input_tokens = null, output_tokens = null, cache_read_tokens = null,
           cache_write_tokens = null, total_tokens = null, context_breakdown = null,
           usage_totals = null, duration_ms = null, response_ms = null, ttft_ms = null, finished = 0,
           created_at = ?, variant_index = ?, variant_count = ?,
           provider_id = (select provider_id from sessions where id = ?),
           model_id = (select model_id from sessions where id = ?)
         where id = ? and session_id = ?`,
    ).run(now, index, count, sessionId, sessionId, last.id, sessionId)

    insertRunLease(
      db,
      { runId: input.runId, sessionId, messageId: last.id, owner: input.owner },
      now,
    )

    touchSession(db, sessionId)
    dropStaleCompaction(db, sessionId)

    return last.id
  })

/** The row stays the same, so a run started afterwards still writes into it. */
export const switchReplyVariant = (input: {
  sessionId: string
  messageId: string
  direction: -1 | 1
}) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)

    const row = db
      .prepare('select * from messages where id = ? and session_id = ?')
      .get(input.messageId, sessionId) as MessageRow | undefined

    if (!row || row.role !== 'assistant') {
      throw new AppError('chat.regenerateMissingReply')
    }

    const promptId = promptIdOf(db, sessionId, row.seq)

    if (!promptId) {
      return
    }

    const count = row.variant_count
    let index = row.variant_index + input.direction
    let snapshot: ReplySnapshot | undefined

    while (index >= 0 && index < count) {
      const archived = db
        .prepare(
          `select snapshot from reply_variants
           where session_id = ? and prompt_id = ? and variant_index = ?`,
        )
        .get(sessionId, promptId, index) as { snapshot: string } | undefined

      snapshot = archived ? parseSnapshot(archived.snapshot) : undefined

      if (snapshot) {
        break
      }

      index += input.direction
    }

    if (!snapshot) {
      return
    }

    archiveReply(db, sessionId, promptId, row)
    applySnapshot(db, row.id, snapshot)
    setMessageVariant(db, row.id, index, count)
    removeArchivedVariant(db, sessionId, promptId, index)

    // An answer inside the summarized prefix was written into the summary as it stood then
    dropCompactionCovering(db, sessionId, row.seq)

    db.prepare('update sessions set updated_at = ? where id = ?').run(
      new Date().toISOString(),
      sessionId,
    )
  })

/**
 * The lease is opened against the existing row, so recovery and the live state read the same reply; a
 * reply cut short by the app closing may end mid-token and is not resumable.
 */
export const beginContinueRun = (input: { sessionId: string; runId: string; owner: string }) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)

    const last = db
      .prepare('select * from messages where session_id = ? order by seq desc limit 1')
      .get(sessionId) as MessageRow | undefined

    if (!last || last.role !== 'assistant' || !last.finished || last.error || last.interrupted) {
      throw new AppError('chat.continueMissingReply')
    }

    const now = new Date().toISOString()

    db.prepare('update messages set finished = 0 where id = ?').run(last.id)
    insertRunLease(
      db,
      { runId: input.runId, sessionId, messageId: last.id, owner: input.owner },
      now,
    )

    touchSession(db, sessionId)

    // So the reply keeps one set of totals, one rate and one duration across both halves of its text
    return {
      replyId: last.id,
      parts: parseChatParts(last.parts) ?? [],
      usage: usageOf(last),
      ...(typeof last.response_ms === 'number' ? { responseMs: last.response_ms } : {}),
      ...(typeof last.duration_ms === 'number' ? { durationMs: last.duration_ms } : {}),
    }
  })

/** Replaces the prompt in place and cuts every message after it; the UI only offers the last prompt. */
export const beginEditRun = (input: {
  sessionId: string
  messageId: string
  runId: string
  owner: string
  replyId: string
  text: string
  /** A `/` command and its expansion. */
  display?: string
  /** An edit replaces the row's parts with these. */
  images?: readonly ChatImage[]
}) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)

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

    db.prepare('update messages set parts = ?, display = ?, transcript = null where id = ?').run(
      storeParts(db, input.messageId, parts, 'replace'),
      input.display && input.display !== text ? input.display : null,
      input.messageId,
    )
    db.prepare('delete from messages where session_id = ? and seq > ?').run(sessionId, row.seq)
    // The prompt survives the edit, so its own variants are not caught by the message cascade
    db.prepare('delete from reply_variants where session_id = ? and prompt_id = ?').run(
      sessionId,
      input.messageId,
    )
    dropCheckpointsFrom(sessionId, row.seq + 1)
    clampPruneBefore(db, sessionId, row.seq)
    touchSession(db, sessionId)
    dropStaleCompaction(db, sessionId)
    openRunLease(db, input)
  })

/** Removes the prompt and everything after it; the prompt goes back to the composer. */
export const rollbackToPrompt = (input: { sessionId: string; messageId: string }) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)

    const row = db
      .prepare('select seq, role from messages where id = ? and session_id = ?')
      .get(input.messageId, sessionId) as { seq: number; role: string } | undefined

    if (!row || row.role !== 'user') {
      throw new AppError('chat.rollbackMissingPrompt')
    }

    db.prepare('delete from messages where session_id = ? and seq >= ?').run(sessionId, row.seq)
    // New messages reuse the seqs this cut freed; a boundary past them would prune them on arrival
    clampPruneBefore(db, sessionId, row.seq - 1)
    dropCheckpointsFrom(sessionId, row.seq)
    touchSession(db, sessionId)
    dropStaleCompaction(db, sessionId)
  })

type StartSessionInput = {
  id: string
  containerId: string
  /** null is the built-in behaviour. */
  agentId?: string | null
  model: ChatModelRef
  effort: ChatEffortLevel
  prompt: string
  display?: string
  images?: readonly ChatImage[]
  runId: string
  owner: string
  replyId: string
}

/** One transaction, so an empty conversation never exists: until this runs there is only a draft. */
export const startSession = (input: StartSessionInput) => {
  const begun = transaction(() => {
    const db = chatDatabase()
    const id = assertSessionId(input.id)
    const now = new Date().toISOString()

    // `or ignore`: a second submit for the same id must reuse the row, not fail or replace its model
    db.prepare(
      `insert or ignore into sessions
         (id, container_id, agent_id, title, created_at, updated_at, provider_id, model_id, effort)
       values (?, ?, ?, '', ?, ?, ?, ?, ?)`,
    ).run(
      id,
      liveContainerId(db, assertContainerId(input.containerId)),
      input.agentId ?? null,
      now,
      now,
      input.model.providerId,
      input.model.modelId,
      input.effort,
    )

    const begun = beginRunIn(db, {
      sessionId: id,
      runId: input.runId,
      owner: input.owner,
      replyId: input.replyId,
      prompt: input.prompt,
      ...(input.display ? { display: input.display } : {}),
      ...(input.images ? { images: input.images } : {}),
    })

    db.prepare('delete from drafts where id = ?').run(id)

    return begun
  })

  // After the commit, never inside it: a rollback must not leave a draft whose pictures are gone
  forgetDraftImages(input.id)

  return begun
}

/**
 * A tool output or a thinking block never reaches the transcript, so this is where the text lives and
 * what lets a recovered reply show its steps. Replaced whole.
 */
export const saveReplyParts = (runId: string, parts: readonly ChatPart[]) =>
  transaction(() => {
    const db = chatDatabase()
    const messageId = messageIdOfRun(db, runId)

    if (!messageId) {
      return
    }

    db.prepare('update messages set parts = ? where id = ?').run(
      storeParts(db, messageId, parts, 'merge'),
      messageId,
    )
  })

/**
 * Written at every round boundary: the transcript is the history the next turn replays, never rebuilt
 * from the parts.
 */
export const saveReplyTranscript = (runId: string, transcript: string | null) => {
  const db = chatDatabase()
  const messageId = messageIdOfRun(db, runId)

  if (!messageId) {
    return
  }

  db.prepare('update messages set transcript = ? where id = ?').run(transcript, messageId)
}

export const readReplyTranscript = (runId: string): string | null => {
  const row = chatDatabase()
    .prepare(
      `select m.transcript as transcript from runs r
         join messages m on m.id = r.message_id
        where r.id = ?`,
    )
    .get(runId) as { transcript: string | null } | undefined

  return row?.transcript ?? null
}

export const savePromptTranscript = (messageId: string, transcript: string | null) => {
  chatDatabase()
    .prepare('update messages set transcript = ? where id = ?')
    .run(transcript, messageId)
}

type RunOutcome = 'done' | 'error' | 'aborted'

type FinishRunInput = {
  runId: string
  /** The lease owner; a run another instance reclaimed is no longer this process's to settle. */
  owner: string
  parts?: ChatPart[]
  /** The messages this reply sent, ending with the answer it produced. */
  transcript?: string | null
  error?: string
  usage?: ChatUsage
  durationMs?: number
  responseMs?: number
  ttftMs?: number
  outcome: RunOutcome
  /** A window had the conversation on screen, so the reply that landed is already read. */
  read?: boolean
}

/** The final parts replace whatever the snapshots had written. */
export const finishRun = (input: FinishRunInput) =>
  transaction(() => {
    const db = chatDatabase()
    const run = db
      .prepare(
        'select id, session_id, message_id from runs where id = ? and owner = ? and ended_at is null',
      )
      .get(input.runId, input.owner) as RunRow | undefined

    if (!run) {
      return
    }

    const now = new Date().toISOString()
    const stopped = input.outcome === 'aborted'

    if (input.parts?.length || input.error) {
      const parts = input.parts?.length ? input.parts : []

      db.prepare(
        `update messages set parts = ?, transcript = ?, error = ?, interrupted = 0, stopped = ?,
             input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,
             total_tokens = ?, context_breakdown = ?, usage_totals = ?, duration_ms = ?,
             response_ms = ?, ttft_ms = ?, finished = 1
           where id = ? and session_id = ?`,
      ).run(
        storeParts(db, run.message_id, parts, 'merge'),
        input.transcript ?? null,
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
        input.responseMs ?? null,
        input.ttftMs ?? null,
        run.message_id,
        run.session_id,
      )
    } else if (restoreArchivedReply(db, run)) {
    } else if (stopped) {
      // Nothing was said, but the reader still has to see that the prompt was stopped
      db.prepare(
        'update messages set stopped = 1, finished = 1, interrupted = 0 where id = ? and session_id = ?',
      ).run(run.message_id, run.session_id)
    } else {
      db.prepare('delete from messages where id = ? and session_id = ?').run(
        run.message_id,
        run.session_id,
      )
    }

    db.prepare('update runs set ended_at = ? where id = ?').run(now, input.runId)
    // The read mark lands with the outcome, so a reply in an open window is never briefly unread.
    db.prepare('update sessions set updated_at = ?, run_status = ?, unread = ? where id = ?').run(
      now,
      stopped ? null : input.outcome,
      stopped || input.read ? 0 : 1,
      run.session_id,
    )
  })

/** How long an instance may go without a heartbeat before its leases are considered abandoned. */
const instanceStaleMs = 3 * 60 * 1000

type OpenRunRow = {
  id: string
  session_id: string
  message_id: string
  owner: string
}

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0)

    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** A registered instance is alive while its process exists and its heartbeat is recent. */
const instanceAlive = (db: DatabaseSync, id: string, now: number) => {
  const row = db.prepare('select pid, heartbeat_at from instances where id = ?').get(id) as
    | { pid: number; heartbeat_at: string }
    | undefined

  if (!row || !pidAlive(row.pid)) {
    return false
  }

  const beat = Date.parse(row.heartbeat_at)

  return Number.isFinite(beat) && now - beat <= instanceStaleMs
}

const openRunOf = (db: DatabaseSync, sessionId: string) =>
  db
    .prepare(
      'select id, session_id, message_id, owner from runs where session_id = ? and ended_at is null',
    )
    .get(sessionId) as OpenRunRow | undefined

/** The dead owner's reply stops at its last snapshot: nothing else will ever finish it. */
const settleInterruptedRun = (db: DatabaseSync, run: OpenRunRow, now: string) => {
  db.prepare('update messages set interrupted = 1, finished = 1 where id = ?').run(run.message_id)
  db.prepare('update runs set ended_at = ? where id = ?').run(now, run.id)
  db.prepare(
    `update sessions set updated_at = ?, run_status = 'interrupted', unread = 1 where id = ?`,
  ).run(now, run.session_id)
}

/**
 * One turn per conversation across every process sharing the database: a live owner keeps the
 * session busy, a dead owner's lease is settled on the spot so a crash cannot block the session.
 */
const ensureSessionIdle = (db: DatabaseSync, sessionId: string) => {
  const open = openRunOf(db, sessionId)

  if (!open) {
    return
  }

  const now = Date.now()

  if (instanceAlive(db, open.owner, now)) {
    throw new AppError('chat.busy')
  }

  settleInterruptedRun(db, open, new Date(now).toISOString())
  db.prepare('delete from runs where id = ?').run(open.id)
}

/** For a long job that holds no lease (a manual compaction): refuses while an instance runs the session. */
export const assertSessionIdle = (sessionId: string) =>
  transaction(() => ensureSessionIdle(chatDatabase(), assertSessionId(sessionId)))

export const registerInstance = (id: string, pid: number) => {
  chatDatabase()
    .prepare(
      `insert into instances (id, pid, heartbeat_at) values (?, ?, ?)
       on conflict (id) do update set pid = excluded.pid, heartbeat_at = excluded.heartbeat_at`,
    )
    .run(id, pid, new Date().toISOString())
}

export const heartbeatInstance = (id: string) => {
  chatDatabase()
    .prepare('update instances set heartbeat_at = ? where id = ?')
    .run(new Date().toISOString(), id)
}

export const unregisterInstance = (id: string) => {
  chatDatabase().prepare('delete from instances where id = ?').run(id)
}

/**
 * A lease belongs to the instance that opened it; only a dead owner's open run is a crash. A live
 * owner's rows stay untouched: that instance may be writing the reply right now.
 */
export const recoverInterruptedRuns = () =>
  transaction(() => {
    const db = chatDatabase()
    const now = Date.now()
    const nowIso = new Date(now).toISOString()

    for (const row of db.prepare('select id from instances').all() as { id: string }[]) {
      if (!instanceAlive(db, row.id, now)) {
        db.prepare('delete from instances where id = ?').run(row.id)
      }
    }

    // Dead instances were pruned above, so a remaining row means a live owner
    const live = new Set(
      (db.prepare('select id from instances').all() as { id: string }[]).map((row) => row.id),
    )
    const runs = db
      .prepare(
        'select id, session_id, message_id, owner from runs where ended_at is null order by started_at',
      )
      .all() as OpenRunRow[]
    const recovered: string[] = []

    for (const run of runs) {
      if (live.has(run.owner)) {
        continue
      }

      settleInterruptedRun(db, run, nowIso)
      recovered.push(run.session_id)
    }

    // Bookkeeping rows of dead instances go; a live owner keeps its settled leases because its
    // post-finish writes (changed files, suggestions) still look them up by run id.
    db.prepare(
      'delete from runs where ended_at is not null and owner not in (select id from instances)',
    ).run()

    return recovered
  })
