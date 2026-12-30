import type { AgentToolSnapshot } from '../tools/tool-catalog.js'
import type {
  ChatAgentRef,
  ChatContainer,
  ChatContainerKind,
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
  ChatSessionMeta,
  ChatSessionRef,
  ChatSessionSummary,
  ChatSubagentSummary,
  ChatTodo,
  ChatUsage,
  ChatUsageRequest,
  ChatUsageRow,
  ChatUsageTotals,
  SharedBoardKind,
  SharedBoardOutcome,
  WorkspaceRoot,
} from './chat.js'
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { AppError } from '../core/app-error.js'
import { isRecord } from '../core/guards.js'
import { parseAgentToolSnapshot } from '../tools/tool-catalog.js'
import { rootAvailable } from '../workspace/availability.js'
import { sameWorkspaceLocation } from '../workspace/connections.js'
import { clampPruneBefore, compactionOf, dropStaleCompaction } from './chat-compaction-store.js'
import { chatDatabase, messagesColumns, sessionsColumns, transaction } from './chat-db.js'
import { assertSessionId } from './chat-ids.js'
import { ensureSessionIdle, heldByLiveOwner } from './chat-lease.js'
import { storePartImages, storeParts, usageOf, type MessageRow } from './chat-message-row.js'
import { titleFromPrompt } from './chat-title.js'
import {
  archiveReply,
  copyPromptVariants,
  dropPromptVariants,
  insertArchivedVariant,
  parseSnapshot,
  promptIdOf,
  restoreArchivedReply,
  type ReplySnapshot,
} from './chat-variant-store.js'
import { wireMessageOf } from './chat-wire.js'
import { isSharedTaskStatus } from './chat.js'
import {
  chatHistoryPageChars,
  chatHistoryPageRawChars,
  chatSessionIdPattern,
  defaultChatContainerId,
  messageMetaOf,
  messageShownSizeOf,
  modelValueOf,
  pageStartOf,
  parseChatParts,
  historyEntryOf,
  isIncompleteReply,
  isSharedBoardOutcome,
  parseChatTodos,
  parseChatUsageTotals,
  parseModelValue,
  persistedPartOf,
} from './chat.js'
import { dropChildCheckpointsSince, dropCheckpointsFrom } from './checkpoints.js'
import { forgetDraftImages, pruneDraftImages } from './draft-images.js'
import { clearSessionPauses } from './pauses.js'
import { dropPromptUpdatePast } from './prompt-updates.js'
import { clearToolIntents } from './tool-intents.js'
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
  squad_id: string | null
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
  side_usage_totals: string | null
  parent_session_id: string | null
  parent_tool_call_id: string | null
  subagent_name: string | null
  subagent_role: string | null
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
  squad_id: string | null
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

type RunRow = {
  id: string
  session_id: string
  message_id: string
}

const assertContainerId = (id: string) => {
  if (!chatSessionIdPattern.test(id)) {
    throw new AppError('chat.containerInvalid')
  }

  return id
}

// The plain text lives only in the text parts
const textContentOf = (parts: ChatPart[]) =>
  parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')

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
    ...(row.truncated ? { truncated: true } : {}),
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
  !message.parts?.length &&
  !message.error &&
  !message.interrupted &&
  !message.stopped &&
  !message.truncated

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

// A container without a workspace file is a multi-folder workspace exactly when it holds several roots.
const kindWithRoots = (
  kind: ChatContainerKind,
  file: string | null,
  roots: WorkspaceRoot[],
): ChatContainerKind => {
  if (kind === 'folder' && roots.length > 1) {
    return 'workspace'
  }

  if (kind === 'workspace' && file === null && roots.length <= 1) {
    return 'folder'
  }

  return kind
}

const containerOf = (row: ContainerRow): ChatContainer => {
  const roots = rootsOf(row.roots)
  const kind = kindWithRoots(kindOf(row.kind), row.file, roots)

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
      'delete from prompt_state where session_id in (select id from sessions where container_id = ?)',
    ).run(containerId)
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
    const kind = kindWithRoots(kindOf(row.kind), row.file, roots)
    const stored = { ...row, kind, roots: JSON.stringify(roots) }

    db.prepare('update containers set kind = ?, roots = ?, updated_at = ? where id = ?').run(
      kind,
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
    squadId: row.squad_id ?? null,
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
  /** The model hit its output token limit mid-reply. */
  truncated?: boolean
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
  const partsJson = refs.length ? JSON.stringify(refs) : null
  // The shorthand is only worth storing when it says something the sent text does not
  const storedDisplay = message.display && message.display !== message.text ? message.display : null
  const meta = messageMetaOf(message.role, parts, storedDisplay)

  db.prepare(
    `insert into messages (${messagesColumns}, parts_len, shown_len, toc_preview, image_count, tool_call_count)
     values (?, ?, (select coalesce(max(seq), 0) + 1 from messages where session_id = ?),
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, length(?), ?, ?, ?, ?)`,
  ).run(
    message.id,
    message.sessionId,
    message.sessionId,
    message.role,
    message.model?.providerId ?? null,
    message.model?.modelId ?? null,
    partsJson,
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
    storedDisplay,
    message.truncated ? 1 : 0,
    partsJson,
    meta.shownLen,
    meta.tocPreview,
    meta.imageCount,
    meta.toolCallCount,
  )

  storePartImages(db, message.id, parts, 'merge')
}

const messageColumns = `id, seq, role, provider_id, model_id, parts, display, created_at, error, interrupted, stopped,
  input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  total_tokens, context_breakdown, usage_totals, duration_ms, response_ms, ttft_ms,
  variant_index, variant_count, truncated`

// parts_len is a stored column, so the check never reads the parts text or its overflow pages.
const visibleMessageCondition = `(parts_len > 4
  or error is not null or interrupted = 1 or stopped = 1 or truncated = 1)`

const readSessionRow = (id: string): SessionRow | undefined =>
  chatDatabase()
    .prepare(
      `select id, container_id, agent_id, squad_id, title, title_auto, created_at, updated_at, provider_id,
              model_id, effort, todos, context_summary, context_compacted_seq, context_compacted_at,
              context_estimated_tokens, side_usage_totals,
              parent_session_id, parent_tool_call_id, subagent_name, subagent_role
         from sessions where id = ?`,
    )
    .get(assertSessionId(id)) as SessionRow | undefined

const sessionOfRow = (row: SessionRow, messages: ChatMessage[]): ChatSession => {
  const compaction = compactionOf(row)
  const sideUsage = parseChatUsageTotals(row.side_usage_totals)

  return {
    id: row.id,
    containerId: row.container_id,
    ...(row.parent_session_id ? { parentSessionId: row.parent_session_id } : {}),
    ...(row.parent_tool_call_id ? { parentToolCallId: row.parent_tool_call_id } : {}),
    ...(row.subagent_name ? { subagentName: row.subagent_name } : {}),
    ...(row.subagent_role ? { subagentRole: row.subagent_role } : {}),
    squadId: row.squad_id ?? null,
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
    ...(sideUsage ? { sideUsage } : {}),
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

/** The session row alone: a broadcast that names the session does not need its messages. */
export const readChatSessionMeta = (id: string): ChatSessionMeta | undefined => {
  const row = readSessionRow(id)

  if (!row) {
    return undefined
  }

  const { messages: _messages, ...meta } = sessionOfRow(row, [])

  return meta
}

/** One conversation view: recent complete messages (or from `fromSeq`) plus lightweight history. */
export const readChatSessionView = (
  id: string,
  options: { fromSeq?: number } = {},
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
              total_tokens, context_breakdown, usage_totals, ttft_ms,
              parts_len, shown_len, toc_preview, image_count,
              case when role = 'user' and (toc_preview is null or image_count is null) then parts end as parts,
              case when role = 'user' and toc_preview is null then display end as display
         from messages
        where session_id = ? and finished = 1 and ${visibleMessageCondition}
        order by seq`,
    )
    .all(sessionId) as HistoryRow[]
  const entries: ChatHistoryEntry[] = historyRows.map((entry) => {
    const usage = usageOf(entry)

    if (
      entry.role !== 'user' ||
      (entry.toc_preview !== null &&
        entry.toc_preview !== undefined &&
        entry.image_count !== null &&
        entry.image_count !== undefined)
    ) {
      const base = historyEntryOf({
        id: entry.id,
        seq: entry.seq,
        role: entry.role,
        content: '',
        createdAt: entry.created_at,
        ...(usage ? { usage } : {}),
        ...(typeof entry.ttft_ms === 'number' ? { ttftMs: entry.ttft_ms } : {}),
        ...(entry.provider_id && entry.model_id
          ? { model: { providerId: entry.provider_id, modelId: entry.model_id } }
          : {}),
      })

      if (entry.role === 'user') {
        return {
          ...base,
          prompt: { text: entry.toc_preview ?? '', images: entry.image_count ?? 0 },
        }
      }

      return base
    }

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
      ...(typeof entry.ttft_ms === 'number' ? { ttftMs: entry.ttft_ms } : {}),
      ...(entry.provider_id && entry.model_id
        ? { model: { providerId: entry.provider_id, modelId: entry.model_id } }
        : {}),
    })
  })
  const hasAllShownLen = historyRows.every(
    (entry) => entry.shown_len !== null && entry.shown_len !== undefined,
  )
  const rawStart = hasAllShownLen
    ? pageStartOf(
        historyRows,
        (entry) => entry.shown_len ?? 0,
        chatHistoryPageChars,
        pageRawSizeOf,
        chatHistoryPageRawChars,
      )
    : pageStartOf(historyRows, pageRawSizeOf, chatHistoryPageRawChars)
  const requestedStart =
    options.fromSeq !== undefined
      ? historyRows.findIndex((entry) => entry.seq >= options.fromSeq!)
      : -1
  const startIndex = requestedStart >= 0 ? Math.min(requestedStart, rawStart) : rawStart
  const first = historyRows[startIndex]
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
  const candidates = rows.map(messageOf).filter((message) => !isBlank(message))
  let shownStart = 0

  if (hasAllShownLen) {
    shownStart = 0
  } else {
    const defaultShownStart = pageStartOf(candidates, messageShownSizeOf, chatHistoryPageChars)
    const requestedCandidateStart =
      options.fromSeq !== undefined
        ? candidates.findIndex((entry) => entry.seq >= options.fromSeq!)
        : -1

    shownStart =
      requestedCandidateStart >= 0
        ? Math.min(requestedCandidateStart, defaultShownStart)
        : defaultShownStart
  }

  const messages = candidates.slice(shownStart).map(wireMessageOf)

  return {
    session: sessionOfRow(row, messages),
    history: { hasEarlier: startIndex > 0 || shownStart > 0, entries },
  }
}

/** Tool calls across every finished message, read from the maintained count column. */
export const readChatToolCalls = (sessionId: string): number => {
  const row = chatDatabase()
    .prepare(
      `select coalesce(sum(
         case when m.tool_call_count is not null then m.tool_call_count
         else (select count(*)
                 from json_each(case when json_valid(m.parts) then m.parts else '[]' end)
                where json_extract(value, '$.type') = 'tool')
         end
       ), 0) as count
         from messages m
        where m.session_id = ? and m.finished = 1`,
    )
    .get(assertSessionId(sessionId)) as { count: number }

  return Number(row.count)
}

type PageRow = {
  parts_len: number | null
  shown_len?: number | null
  toc_preview?: string | null
  image_count?: number | null
}

type HistoryRow = MessageRow & PageRow

const pageRawSizeOf = (row: PageRow) => row.parts_len ?? 0

/** The page of finished messages directly before `beforeSeq`, without reading older rows whole. */
export const readChatMessagesBefore = (sessionId: string, beforeSeq: number): ChatMessagePage => {
  const db = chatDatabase()
  const id = assertSessionId(sessionId)
  const older = db
    .prepare(
      `select seq, parts_len, shown_len
         from messages
        where session_id = ? and finished = 1 and seq < ? and ${visibleMessageCondition}
        order by seq`,
    )
    .all(id, beforeSeq) as (PageRow & { seq: number })[]

  if (older.length === 0) {
    return { messages: [], hasEarlier: false }
  }

  const hasAllShownLen = older.every(
    (entry) => entry.shown_len !== null && entry.shown_len !== undefined,
  )
  const rawStart = hasAllShownLen
    ? pageStartOf(
        older,
        (entry) => entry.shown_len ?? 0,
        chatHistoryPageChars,
        pageRawSizeOf,
        chatHistoryPageRawChars,
      )
    : pageStartOf(older, pageRawSizeOf, chatHistoryPageRawChars)
  const rows = db
    .prepare(
      `select ${messageColumns}
         from messages
        where session_id = ? and finished = 1 and seq >= ? and seq < ?
        order by seq`,
    )
    .all(id, older[rawStart]!.seq, beforeSeq) as MessageRow[]
  const candidates = rows.map(messageOf).filter((message) => !isBlank(message))
  const shownStart = hasAllShownLen
    ? 0
    : pageStartOf(candidates, messageShownSizeOf, chatHistoryPageChars)

  return {
    messages: candidates.slice(shownStart).map(wireMessageOf),
    hasEarlier: rawStart > 0 || shownStart > 0,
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
export const readMessageImageRaw = (
  messageId: string,
  partId: string,
): { mimeType: string; bytes: Uint8Array } | undefined => {
  const row = chatDatabase()
    .prepare('select mime_type, bytes from message_images where message_id = ? and part_id = ?')
    .get(messageId, partId) as { mime_type: string; bytes: Uint8Array } | undefined

  return row ? { mimeType: row.mime_type, bytes: row.bytes } : undefined
}

export const readMessageImage = (messageId: string, partId: string): ChatImage | undefined => {
  const row = readMessageImageRaw(messageId, partId)

  return row
    ? { mimeType: row.mimeType, data: Buffer.from(row.bytes).toString('base64') }
    : undefined
}

/** A row part names the picture; a live one carries it, so no read is needed before it reaches disk. */
export const readPartImage = (messageId: string, part: ChatPicture): ChatImage | undefined =>
  part.data === undefined
    ? readMessageImage(messageId, part.id)
    : { data: part.data, mimeType: part.mimeType }

type StoredToolImages = {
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
    const row = db
      .prepare('select role, parts, transcript, display from messages where id = ?')
      .get(messageId) as
      | { role: ChatRole; parts: string | null; transcript: string | null; display: string | null }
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
    const meta = messageMetaOf(row?.role ?? 'assistant', nextParts, row?.display ?? null)
    const partsJson = storeParts(db, messageId, nextParts, 'merge')

    db.prepare(
      `update messages
          set parts = ?, parts_len = length(?), transcript = ?, shown_len = ?, toc_preview = ?, image_count = ?, tool_call_count = ?
        where id = ?`,
    ).run(
      partsJson,
      partsJson,
      imagesOfToolResult(row?.transcript ?? null, partId, pictures),
      meta.shownLen,
      meta.tocPreview,
      meta.imageCount,
      meta.toolCallCount,
      messageId,
    )

    return { ...found, images: pictures }
  })

type UsageColumns = Pick<MessageRow, 'usage_totals'>

const totalsOf = (row: UsageColumns): ChatUsageTotals =>
  parseChatUsageTotals(row.usage_totals) ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }

const plusUsageTotals = (base: ChatUsageTotals, call: ChatUsageRequest): ChatUsageTotals => ({
  ...base,
  input: base.input + call.input,
  cacheRead: base.cacheRead + call.cacheRead,
  cacheWrite: base.cacheWrite + call.cacheWrite,
  output: base.output + call.output,
  ...(call.imageOutput !== undefined
    ? { imageOutput: (base.imageOutput ?? 0) + call.imageOutput }
    : {}),
  requests: [...(base.requests ?? []), call],
})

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

    const totals = plusUsageTotals(totalsOf(row), call)

    db.prepare('update messages set usage_totals = ? where id = ?').run(
      JSON.stringify(totals),
      messageId,
    )

    return true
  })

/** Records one billed call on the session itself: titles and follow-up suggestions own no reply. */
export const addSessionUsage = (sessionId: string, call: ChatUsageRequest): boolean =>
  transaction(() => {
    const db = chatDatabase()
    const id = assertSessionId(sessionId)
    const row = db.prepare('select side_usage_totals from sessions where id = ?').get(id) as
      | Pick<SessionRow, 'side_usage_totals'>
      | undefined

    if (!row) {
      return false
    }

    const base = parseChatUsageTotals(row.side_usage_totals) ?? {
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
    }
    const stamped = { ...call, usedAt: call.usedAt ?? new Date().toISOString() }
    const totals = plusUsageTotals(base, stamped)

    db.prepare('update sessions set side_usage_totals = ? where id = ?').run(
      JSON.stringify(totals),
      id,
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
        where parent_session_id is null
       order by updated_at desc, created_at desc, id`,
    )
    .all() as SummaryRow[]

  return rows.map(summaryOf)
}

type ChildSessionRecord = Omit<ChatSubagentSummary, 'running' | 'waiting'>

/** Direct child subagent sessions belonging to `parentSessionId`, oldest first. */
export const listChildSessions = (parentSessionId: string): ChildSessionRecord[] => {
  const rows = chatDatabase()
    .prepare(
      `select s.id, s.parent_session_id, s.parent_tool_call_id, s.agent_id,
              s.subagent_name, s.subagent_role, s.provider_id, s.model_id, s.title,
              s.created_at, s.updated_at, s.run_status,
              (select count(*) from messages m where m.session_id = s.id and m.finished = 1) as message_count
         from sessions s
        where s.parent_session_id = ?
        order by s.created_at asc, s.id asc`,
    )
    .all(assertSessionId(parentSessionId)) as {
    id: string
    parent_session_id: string
    parent_tool_call_id: string | null
    agent_id: string | null
    subagent_name: string | null
    subagent_role: string | null
    provider_id: string
    model_id: string
    title: string
    created_at: string
    updated_at: string
    run_status: ChatRunStatus | null
    message_count: number
  }[]

  return rows.map((row) => ({
    id: row.id,
    parentSessionId: row.parent_session_id,
    ...(row.parent_tool_call_id ? { parentToolCallId: row.parent_tool_call_id } : {}),
    agentId: row.agent_id,
    agentName: row.subagent_name ?? row.agent_id ?? 'Member',
    ...(row.subagent_role ? { role: row.subagent_role } : {}),
    model: { providerId: row.provider_id, modelId: row.model_id },
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    runStatus: row.run_status,
    messageCount: row.message_count,
  }))
}

export const childSessionIdsOf = (parentSessionId: string): string[] => {
  const rows = chatDatabase()
    .prepare('select id from sessions where parent_session_id = ?')
    .all(assertSessionId(parentSessionId)) as { id: string }[]

  return rows.map((row) => row.id)
}

/** Direct child session ids grouped by parent session id. */
export const listChildIdsByParent = (): Map<string, string[]> => {
  const rows = chatDatabase()
    .prepare(
      `select id, parent_session_id from sessions
        where parent_session_id is not null
        order by created_at asc, id asc`,
    )
    .all() as { id: string; parent_session_id: string }[]
  const grouped = new Map<string, string[]>()

  for (const row of rows) {
    let list = grouped.get(row.parent_session_id)

    if (!list) {
      list = []
      grouped.set(row.parent_session_id, list)
    }

    list.push(row.id)
  }

  return grouped
}

const dropChildActivitySince = (
  db: DatabaseSync,
  parentSessionId: string,
  sinceCreatedAt: string,
) => {
  dropChildCheckpointsSince(parentSessionId, sinceCreatedAt)
  db.prepare(
    `delete from messages
      where session_id in (select id from sessions where parent_session_id = ?)
        and created_at >= ?`,
  ).run(parentSessionId, sinceCreatedAt)
  db.prepare('delete from sessions where parent_session_id = ? and created_at >= ?').run(
    parentSessionId,
    sinceCreatedAt,
  )
  db.prepare('delete from shared_board where session_id = ? and created_at >= ?').run(
    parentSessionId,
    sinceCreatedAt,
  )

  const deletedTaskRows = db
    .prepare('select id from shared_tasks where session_id = ? and created_at >= ?')
    .all(parentSessionId, sinceCreatedAt) as { id: number }[]

  if (deletedTaskRows.length > 0) {
    const deletedIds = new Set(deletedTaskRows.map((row) => row.id))
    db.prepare('delete from shared_tasks where session_id = ? and created_at >= ?').run(
      parentSessionId,
      sinceCreatedAt,
    )
    const dependentRows = db
      .prepare(
        'select id, depends_on from shared_tasks where session_id = ? and depends_on is not null',
      )
      .all(parentSessionId) as { id: number; depends_on: string }[]
    const updateDeps = db.prepare(
      'update shared_tasks set depends_on = ? where session_id = ? and id = ?',
    )

    for (const row of dependentRows) {
      let parsed: unknown

      try {
        parsed = JSON.parse(row.depends_on)
      } catch {
        continue
      }

      if (!Array.isArray(parsed)) {
        continue
      }

      const nextDeps = parsed.filter(
        (depId): depId is number => typeof depId === 'number' && !deletedIds.has(depId),
      )

      if (nextDeps.length !== parsed.length) {
        updateDeps.run(nextDeps.length ? JSON.stringify(nextDeps) : null, parentSessionId, row.id)
      }
    }
  }
}

export type ChatMessageRun = {
  id: string
  createdAt: string
  finished: boolean
  content: string
  durationMs?: number
  error?: string
  interrupted?: boolean
  stopped?: boolean
  truncated?: boolean
}

/** Every assistant reply of a session as one run: its start row, persisted duration and text. */
export const listMessageRuns = (sessionId: string): ChatMessageRun[] => {
  const rows = chatDatabase()
    .prepare(
      `select id, seq, role, parts, created_at, error, interrupted, stopped, truncated, finished, duration_ms
         from messages
        where session_id = ? and role = 'assistant'
        order by seq`,
    )
    .all(assertSessionId(sessionId)) as Pick<
    MessageRow,
    | 'id'
    | 'seq'
    | 'role'
    | 'parts'
    | 'created_at'
    | 'error'
    | 'interrupted'
    | 'stopped'
    | 'truncated'
    | 'finished'
    | 'duration_ms'
  >[]

  return rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    finished: row.finished === 1,
    content: textContentOf(parseChatParts(row.parts) ?? []),
    ...(typeof row.duration_ms === 'number' ? { durationMs: row.duration_ms } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.interrupted ? { interrupted: true } : {}),
    ...(row.stopped ? { stopped: true } : {}),
    ...(row.truncated ? { truncated: true } : {}),
  }))
}

/** Maps a child session id to the parent reply that holds its spawning tool call. */
export const listChildToolCallMessages = (sessionId: string): Map<string, string> => {
  const rows = chatDatabase()
    .prepare(
      `select m.id as message_id, json_extract(p.value, '$.childSessionId') as child_id
         from messages m, json_each(case when json_valid(m.parts) then m.parts else '[]' end) p
        where m.session_id = ? and json_extract(p.value, '$.type') = 'tool'
          and json_extract(p.value, '$.childSessionId') is not null`,
    )
    .all(assertSessionId(sessionId)) as { message_id: string; child_id: string }[]
  const messages = new Map<string, string>()

  for (const row of rows) {
    if (!messages.has(row.child_id)) {
      messages.set(row.child_id, row.message_id)
    }
  }

  return messages
}

// Archived versions share the live reply's id. Select only usage metadata from their snapshots.
const usageRecords = (db: DatabaseSync, sessionIds?: readonly string[]) => {
  const scope = sessionIds ? 'and m.session_id in (select value from json_each($sessions))' : ''
  const query = db.prepare(
    `with replies as (
       select m.id, m.session_id, m.seq, m.variant_index, m.provider_id, m.model_id,
              m.created_at as used_at, m.usage_totals
         from messages m
        where m.role = 'assistant' and m.finished = 1 ${scope}
          and m.usage_totals is not null
       union all
       select m.id, m.session_id, m.seq, v.variant_index,
              v.provider_id, v.model_id,
              coalesce(v.used_at, m.created_at),
              v.usage_totals
         from reply_variants v
         join messages p on p.id = v.prompt_id
         join messages m on m.session_id = p.session_id and m.seq = p.seq + 1
        where m.role = 'assistant' and v.usage_totals is not null ${scope}
     )
     select r.*, s.title, s.container_id, s.parent_session_id, s.archived_at, s.created_at,
            s.updated_at, c.input, c.output, c.cache_read, c.cache_write, c.request_count
       from replies r
       join sessions s on s.id = r.session_id
       left join copied_usage c on c.message_id = r.id and c.variant_index = r.variant_index
      order by r.session_id, r.seq, r.variant_index`,
  )
  return query.all(sessionIds ? { $sessions: JSON.stringify(sessionIds) } : {}) as (UsageColumns & {
    id: string
    variant_index: number
    session_id: string
    provider_id: string | null
    model_id: string | null
    used_at: string | null
    title: string
    container_id: string
    parent_session_id: string | null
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

const sessionUsageRecords = (db: DatabaseSync, sessionIds?: readonly string[]) =>
  db
    .prepare(
      `select id, container_id, parent_session_id, title, archived_at, created_at, updated_at,
              provider_id, model_id, side_usage_totals
         from sessions
        where side_usage_totals is not null
          ${sessionIds ? 'and id in (select value from json_each($sessions))' : ''}`,
    )
    .all(sessionIds ? { $sessions: JSON.stringify(sessionIds) } : {}) as {
    id: string
    container_id: string
    parent_session_id: string | null
    title: string
    archived_at: string | null
    created_at: string
    updated_at: string
    provider_id: string
    model_id: string
    side_usage_totals: string | null
  }[]

const usageRowsOf = (db: DatabaseSync, sessionIds?: readonly string[]): ChatUsageRow[] => {
  const out: ChatUsageRow[] = []

  for (const row of usageRecords(db, sessionIds)) {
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
      ...(row.parent_session_id ? { parentSessionId: row.parent_session_id } : {}),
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

  for (const row of sessionUsageRecords(db, sessionIds)) {
    const sideUsage = parseChatUsageTotals(row.side_usage_totals)

    for (const request of sideUsage?.requests ?? []) {
      out.push({
        id: row.id,
        ...(row.parent_session_id ? { parentSessionId: row.parent_session_id } : {}),
        containerId: row.container_id,
        archived: row.archived_at !== null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        title: row.title,
        model: request.model ?? { providerId: row.provider_id, modelId: row.model_id },
        usedAt: request.usedAt ?? row.updated_at,
        values: {
          input: request.input,
          output: request.output,
          cacheRead: request.cacheRead,
          cacheWrite: request.cacheWrite,
        },
      })
    }
  }

  return out
}

export const listChatUsageRows = (): ChatUsageRow[] => usageRowsOf(chatDatabase())

/** Usage lines of every descendant session, used to roll a chat's cost up over its subagents. */
export const listDescendantUsageRows = (sessionId: string): ChatUsageRow[] => {
  const rows = chatDatabase()
    .prepare(
      `with recursive tree(id) as (
         select id from sessions where parent_session_id = ?
         union all
         select s.id from sessions s join tree t on s.parent_session_id = t.id
       )
       select id from tree`,
    )
    .all(assertSessionId(sessionId)) as { id: string }[]

  return rows.length
    ? usageRowsOf(
        chatDatabase(),
        rows.map((row) => row.id),
      )
    : []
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

/** Only the prompt depends on the folder, so the tool list is kept. */
export const clearContainerFrozenContext = (containerId: string) =>
  transaction(() => {
    const db = chatDatabase()

    db.prepare(
      'delete from prompt_state where session_id in (select id from sessions where container_id = ?)',
    ).run(containerId)
    db.prepare(
      'update sessions set system_prompt = null, prompt_stamp = null where container_id = ?',
    ).run(containerId)
  })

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

/**
 * The last seq the replay replaces; 0 prunes nothing. Stored rather than recomputed: moving it would
 * change bytes mid-prefix and end the provider's cache.
 */
export const renameChatSession = (id: string, title: string): ChatSessionMeta => {
  const session = readChatSessionMeta(id)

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

    // The caller aborted its own run before deleting; another process's live turn owns what is deleted
    if (heldByLiveOwner(db, sessionId, owner, Date.now())) {
      throw new AppError('chat.busy')
    }

    // Unsent text has no foreign key to the session; messages and runs follow `on delete cascade`.
    db.prepare('delete from drafts where id = ?').run(sessionId)
    db.prepare('delete from sessions where id = ?').run(sessionId)
  })

  // The pictures of that unsent text are files, which no foreign key reaches
  forgetDraftImages(sessionId)
}

const draftColumns = 'id, container_id, agent_id, squad_id, model, html, created_at, updated_at'

export const readChatDraft = (id: string): ChatDraft | undefined =>
  draftOf(
    chatDatabase()
      .prepare(`select ${draftColumns} from drafts where id = ?`)
      .get(assertSessionId(id)) as DraftRow | undefined,
  )

/** An empty box with no agent or squad picked drops the row. */
export const saveChatDraft = (
  id: string,
  html: string,
  containerId: string,
  agentId: string | null = null,
  model: ChatModelRef | null = null,
  squadId: string | null = null,
) => {
  const db = chatDatabase()
  const sessionId = assertSessionId(id)

  if (!html && !agentId && !squadId) {
    db.prepare('delete from drafts where id = ?').run(sessionId)

    return
  }

  const now = new Date().toISOString()

  db.prepare(
    `insert into drafts (id, container_id, agent_id, squad_id, model, html, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (id) do update
       set container_id = excluded.container_id,
           agent_id = excluded.agent_id,
           squad_id = excluded.squad_id,
           model = excluded.model,
           html = excluded.html,
           updated_at = excluded.updated_at`,
  ).run(
    sessionId,
    liveContainerId(db, containerId),
    agentId,
    squadId,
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
  /** May be empty: a prompt that carries images or session references needs no words. */
  prompt: string
  display?: string
  images?: readonly ChatImage[]
  sessionRefs?: readonly ChatSessionRef[]
  agentRefs?: readonly ChatAgentRef[]
  internal?: boolean
}

const partsOfImages = (images: readonly ChatImage[] | undefined): ChatPart[] =>
  (images ?? []).map((image) => ({
    id: randomUUID(),
    type: 'image' as const,
    data: image.data,
    mimeType: image.mimeType,
    ...(image.name ? { name: image.name } : {}),
  }))

const partsOfSessionRefs = (refs: readonly ChatSessionRef[] | undefined): ChatPart[] =>
  (refs ?? []).map((ref) => ({
    id: randomUUID(),
    type: 'session-ref' as const,
    sessionId: ref.sessionId,
    title: ref.title,
  }))

const partsOfAgentRefs = (refs: readonly ChatAgentRef[] | undefined): ChatPart[] =>
  (refs ?? []).map((ref) => ({
    id: randomUUID(),
    type: 'agent-ref' as const,
    agentId: ref.agentId,
    name: ref.name,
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
  clearSessionPauses(sessionId, db)

  const now = new Date().toISOString()
  const prompt = input.prompt.trim()
  const provisional = !session.title
  const title = session.title || titleFromPrompt(prompt)

  const attachments = [
    ...partsOfImages(input.images),
    ...partsOfSessionRefs(input.sessionRefs),
    ...partsOfAgentRefs(input.agentRefs),
    ...(input.internal ? [{ id: randomUUID(), type: 'wakeup' as const }] : []),
  ]

  insertMessage(db, {
    id: randomUUID(),
    sessionId,
    role: 'user',
    text: prompt,
    ...(input.display ? { display: input.display } : {}),
    createdAt: now,
    ...(attachments.length ? { parts: attachments } : {}),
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

type DuplicateSessionResult = {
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
       values (?, ?, 0, ?, ?, null, null, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      source.squad_id,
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
    db.prepare(
      `insert into prompt_state (session_id, inputs, updates, update_seq)
       select ?, inputs,
         case when update_seq > ? then null else updates end,
         case when update_seq > ? then null else update_seq end
         from prompt_state where session_id = ?`,
    ).run(input.newId, untilSeq, untilSeq, sourceId)
    db.prepare(
      `insert into codemode_store (session_id, key, value, updated_at)
       select ?, key, value, updated_at from codemode_store where session_id = ?`,
    ).run(input.newId, sourceId)
    db.prepare(
      `insert into shared_notes (session_id, name, content, author_agent_id, author_name, updated_at)
       select ?, name, content, author_agent_id, author_name, updated_at from shared_notes where session_id = ?`,
    ).run(input.newId, sourceId)
    db.prepare(
      `insert into shared_tasks (session_id, id, title, description, status, owner, depends_on, files, note, created_at, updated_at)
       select ?, id, title, description, status, owner, depends_on, files, note, created_at, updated_at from shared_tasks where session_id = ?`,
    ).run(input.newId, sourceId)

    const rows = db
      .prepare(
        'select * from messages where session_id = ? and seq <= ? and finished = 1 order by seq',
      )
      .all(sourceId, untilSeq) as MessageRow[]
    const lastCopiedAt = rows.at(-1)?.created_at
    const boardRows = (
      input.untilSeq !== undefined && lastCopiedAt
        ? db
            .prepare(
              `select seq, author_agent_id, author_name, kind, body, mentions, target_agent_id, reply_to_seq, files, outcome, created_at
                 from shared_board where session_id = ? and created_at <= ? order by seq asc`,
            )
            .all(sourceId, lastCopiedAt)
        : db
            .prepare(
              `select seq, author_agent_id, author_name, kind, body, mentions, target_agent_id, reply_to_seq, files, outcome, created_at
                 from shared_board where session_id = ? order by seq asc`,
            )
            .all(sourceId)
    ) as {
      seq: number
      author_agent_id: string | null
      author_name: string
      kind: SharedBoardKind
      body: string
      mentions: string | null
      target_agent_id: string | null
      reply_to_seq: number | null
      files: string | null
      outcome: string | null
      created_at: string
    }[]
    const copyBoard = db.prepare(
      `insert into shared_board
         (id, session_id, seq, author_session_id, author_agent_id, author_name, kind, body, mentions, thread_id, target_agent_id, reply_to_seq, files, outcome, created_at)
       values (?, ?, ?, null, ?, ?, ?, ?, ?, null, ?, ?, ?, ?, ?)`,
    )

    for (const entry of boardRows) {
      copyBoard.run(
        randomUUID(),
        input.newId,
        entry.seq,
        entry.author_agent_id,
        entry.author_name,
        entry.kind,
        entry.body,
        entry.mentions,
        entry.target_agent_id,
        entry.reply_to_seq,
        entry.files,
        entry.outcome,
        entry.created_at,
      )
    }
    const insert = db.prepare(
      `insert into messages (${messagesColumns}, shown_len, toc_preview, image_count, tool_call_count)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        row.truncated,
        row.shown_len ?? null,
        row.toc_preview ?? null,
        row.image_count ?? null,
        row.tool_call_count ?? null,
      )
      copyImages.run(copyId, row.id)
    }

    copyPromptVariants(db, sourceId, input.newId, copied)

    const inherit = db.prepare(
      `insert into copied_usage
         (message_id, variant_index, input, output, cache_read, cache_write, request_count)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const row of usageRecords(db, [input.newId])) {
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
    squadId?: string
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
    truncated?: boolean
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
  sharedNotes?: {
    name: string
    content: string
    authorAgentId: string | null
    authorName: string
    updatedAt: string
  }[]
  sharedTasks?: {
    id: number
    title: string
    description?: string
    status: string
    owner?: string
    dependsOn?: number[]
    files?: string[]
    note?: string
    createdAt: string
    updatedAt: string
  }[]
  sharedBoard?: {
    seq: number
    authorAgentId: string | null
    authorName: string
    kind: SharedBoardKind
    body: string
    mentions?: string[]
    targetAgentId?: string
    replyToSeq?: number
    files?: string[]
    outcome?: SharedBoardOutcome
    createdAt: string
  }[]
}

const parseBoardFiles = (raw: string | null): string[] | undefined => {
  if (!raw) {
    return undefined
  }

  try {
    return normalizeArchiveFiles(JSON.parse(raw))
  } catch {
    return undefined
  }
}

const normalizeArchiveFiles = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined
  }

  const list = value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item, index, all) => Boolean(item) && all.indexOf(item) === index)

  return list.length ? list : undefined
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
      ...(row.truncated ? { truncated: true } : {}),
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
  const noteRows = db
    .prepare(
      `select name, content, author_agent_id, author_name, updated_at
         from shared_notes where session_id = ? order by name asc`,
    )
    .all(id) as {
    name: string
    content: string
    author_agent_id: string | null
    author_name: string
    updated_at: string
  }[]
  const boardRows = db
    .prepare(
      `select seq, author_agent_id, author_name, kind, body, mentions, target_agent_id, reply_to_seq, files, outcome, created_at
         from shared_board where session_id = ? order by seq asc`,
    )
    .all(id) as {
    seq: number
    author_agent_id: string | null
    author_name: string
    kind: SharedBoardKind
    body: string
    mentions: string | null
    target_agent_id: string | null
    reply_to_seq: number | null
    files: string | null
    outcome: string | null
    created_at: string
  }[]
  const sharedNotes = noteRows.map((note) => ({
    name: note.name,
    content: note.content,
    authorAgentId: note.author_agent_id,
    authorName: note.author_name,
    updatedAt: note.updated_at,
  }))
  const taskRows = db
    .prepare(
      `select id, title, description, status, owner, depends_on, files, note, created_at, updated_at
         from shared_tasks where session_id = ? order by id asc`,
    )
    .all(sessionId) as {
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
  }[]
  const sharedTasks = taskRows.map((task) => {
    let dependsOn: number[] | undefined

    if (task.depends_on) {
      try {
        const parsed: unknown = JSON.parse(task.depends_on)

        if (Array.isArray(parsed)) {
          const valid = parsed.filter(
            (item): item is number =>
              typeof item === 'number' && Number.isInteger(item) && item > 0,
          )

          if (valid.length) {
            dependsOn = valid
          }
        }
      } catch {
        dependsOn = undefined
      }
    }

    const files = parseBoardFiles(task.files)

    return {
      id: Number(task.id),
      title: task.title,
      ...(task.description ? { description: task.description } : {}),
      status: task.status,
      ...(task.owner ? { owner: task.owner } : {}),
      ...(dependsOn ? { dependsOn } : {}),
      ...(files ? { files } : {}),
      ...(task.note ? { note: task.note } : {}),
      createdAt: task.created_at,
      updatedAt: task.updated_at,
    }
  })
  const sharedBoard = boardRows.map((entry) => {
    let mentions: string[] | undefined

    if (entry.mentions) {
      try {
        const parsed: unknown = JSON.parse(entry.mentions)

        if (Array.isArray(parsed)) {
          const valid = parsed.filter((item): item is string => typeof item === 'string')

          if (valid.length) {
            mentions = valid
          }
        }
      } catch {
        mentions = undefined
      }
    }

    const files = parseBoardFiles(entry.files)
    const outcome = isSharedBoardOutcome(entry.outcome) ? entry.outcome : undefined

    return {
      seq: entry.seq,
      authorAgentId: entry.author_agent_id,
      authorName: entry.author_name,
      kind: entry.kind,
      body: entry.body,
      ...(mentions ? { mentions } : {}),
      ...(entry.target_agent_id ? { targetAgentId: entry.target_agent_id } : {}),
      ...(entry.reply_to_seq === null ? {} : { replyToSeq: Number(entry.reply_to_seq) }),
      ...(files ? { files } : {}),
      ...(outcome ? { outcome } : {}),
      createdAt: entry.created_at,
    }
  })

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
      ...(session.squad_id ? { squadId: session.squad_id } : {}),
      ...(session.agent_tools ? { agentTools: session.agent_tools } : {}),
      ...(todos?.length ? { todos } : {}),
      ...(session.system_prompt ? { systemPrompt: session.system_prompt } : {}),
      ...(session.prompt_stamp ? { promptStamp: session.prompt_stamp } : {}),
      ...(session.tool_names ? { toolNames: session.tool_names } : {}),
    },
    messages,
    variants,
    ...(sharedNotes.length ? { sharedNotes } : {}),
    ...(sharedTasks.length ? { sharedTasks } : {}),
    ...(sharedBoard.length ? { sharedBoard } : {}),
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
          unread, provider_id, model_id, effort, agent_id, squad_id, agent_tools, todos, system_prompt,
          prompt_stamp, tool_names, context_summary, context_compacted_seq, context_compacted_at,
          context_estimated_tokens)
       values (?, ?, ?, 0, ?, ?, null, null, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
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
      archive.session.squadId ?? null,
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
        ...(message.truncated ? { truncated: true } : {}),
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

    for (const variant of archive.variants) {
      const promptId = bySeq.get(variant.promptSeq)

      if (promptId) {
        insertArchivedVariant(db, {
          sessionId: id,
          promptId,
          variantIndex: variant.variantIndex,
          variantCount: variant.variantCount,
          archivedAt: variant.archivedAt,
          snapshot: variant.snapshot,
        })
      }
    }

    if (archive.sharedNotes?.length) {
      const insertNote = db.prepare(
        `insert or replace into shared_notes (session_id, name, content, author_agent_id, author_name, updated_at)
         values (?, ?, ?, ?, ?, ?)`,
      )

      for (const note of archive.sharedNotes) {
        insertNote.run(
          id,
          note.name,
          note.content,
          note.authorAgentId ?? null,
          note.authorName ?? '',
          note.updatedAt || now,
        )
      }
    }

    if (archive.sharedTasks?.length) {
      const insertTask = db.prepare(
        `insert or replace into shared_tasks
           (session_id, id, title, description, status, owner, depends_on, files, note, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )

      for (const task of archive.sharedTasks) {
        const status = isSharedTaskStatus(task.status) ? task.status : 'pending'
        const dependsOn = Array.isArray(task.dependsOn)
          ? task.dependsOn.filter(
              (item): item is number =>
                typeof item === 'number' && Number.isInteger(item) && item > 0,
            )
          : []
        const files = normalizeArchiveFiles(task.files)

        insertTask.run(
          id,
          task.id,
          task.title,
          task.description ?? '',
          status,
          task.owner ?? null,
          dependsOn.length ? JSON.stringify(dependsOn) : null,
          files ? JSON.stringify(files) : null,
          task.note ?? '',
          task.createdAt || now,
          task.updatedAt || now,
        )
      }
    }

    if (archive.sharedBoard?.length) {
      const insertBoard = db.prepare(
        `insert into shared_board
           (id, session_id, seq, author_session_id, author_agent_id, author_name, kind, body, mentions, thread_id, target_agent_id, reply_to_seq, files, outcome, created_at)
         values (?, ?, ?, null, ?, ?, ?, ?, ?, null, ?, ?, ?, ?, ?)`,
      )

      for (const entry of archive.sharedBoard) {
        const files = normalizeArchiveFiles(entry.files)
        const outcome = isSharedBoardOutcome(entry.outcome) ? entry.outcome : undefined

        insertBoard.run(
          randomUUID(),
          id,
          entry.seq,
          entry.authorAgentId ?? null,
          entry.authorName ?? '',
          entry.kind,
          entry.body,
          entry.mentions?.length ? JSON.stringify(entry.mentions) : null,
          entry.targetAgentId ?? null,
          entry.replyToSeq ?? null,
          files ? JSON.stringify(files) : null,
          outcome ?? null,
          entry.createdAt || now,
        )
      }
    }

    return id
  })

/** The row is reused, so its pictures, seq and checkpoints stay put and the new answer is the next version. */
export const beginRegenerateRun = (input: { sessionId: string; runId: string; owner: string }) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)
    clearSessionPauses(sessionId, db)

    const last = db
      .prepare('select * from messages where session_id = ? order by seq desc limit 1')
      .get(sessionId) as MessageRow | undefined

    if (!last || last.role !== 'assistant') {
      throw new AppError('chat.regenerateMissingReply')
    }

    if (isIncompleteReply(last)) {
      throw new AppError('chat.regenerateIncomplete')
    }

    const promptId = promptIdOf(db, sessionId, last.seq)

    if (promptId) {
      archiveReply(db, sessionId, promptId, last)
    }

    const index = last.variant_count
    const count = index + 1
    const now = new Date().toISOString()

    db.prepare(
      `update messages set parts = null, parts_len = null, transcript = null, error = null, interrupted = 0,
           stopped = 0, truncated = 0, input_tokens = null, output_tokens = null, cache_read_tokens = null,
           cache_write_tokens = null, total_tokens = null, context_breakdown = null,
           usage_totals = null, duration_ms = null, response_ms = null, ttft_ms = null, finished = 0,
           shown_len = 128, toc_preview = null, image_count = 0, tool_call_count = 0,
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

/**
 * The lease is opened against the existing row, so recovery and the live state read the same reply; a
 * reply cut short by the app closing may end mid-token and is not resumable.
 */
export const beginContinueRun = (input: { sessionId: string; runId: string; owner: string }) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)
    clearSessionPauses(sessionId, db)

    const last = db
      .prepare('select * from messages where session_id = ? order by seq desc limit 1')
      .get(sessionId) as MessageRow | undefined

    if (!last || last.role !== 'assistant' || !last.finished || !isIncompleteReply(last)) {
      throw new AppError('chat.continueMissingReply')
    }

    const now = new Date().toISOString()

    db.prepare(
      'update messages set finished = 0, error = null, stopped = 0, interrupted = 0, truncated = 0 where id = ?',
    ).run(last.id)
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
  sessionRefs?: readonly ChatSessionRef[]
  agentRefs?: readonly ChatAgentRef[]
  internal?: boolean
}) =>
  transaction(() => {
    const db = chatDatabase()
    const sessionId = assertSessionId(input.sessionId)

    ensureSessionIdle(db, sessionId)
    clearSessionPauses(sessionId, db)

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
      ...partsOfSessionRefs(input.sessionRefs),
      ...partsOfAgentRefs(input.agentRefs),
    ]

    const storedDisplay = input.display && input.display !== text ? input.display : null
    const meta = messageMetaOf('user', parts, storedDisplay)
    const partsJson = storeParts(db, input.messageId, parts, 'replace')

    db.prepare(
      `update messages
          set parts = ?, parts_len = length(?), display = ?, transcript = null,
              shown_len = ?, toc_preview = ?, image_count = ?, tool_call_count = ?
        where id = ?`,
    ).run(
      partsJson,
      partsJson,
      storedDisplay,
      meta.shownLen,
      meta.tocPreview,
      meta.imageCount,
      meta.toolCallCount,
      input.messageId,
    )
    const cutRow = db
      .prepare('select min(created_at) as cutoff from messages where session_id = ? and seq > ?')
      .get(sessionId, row.seq) as { cutoff: string | null } | undefined

    db.prepare('delete from messages where session_id = ? and seq > ?').run(sessionId, row.seq)
    dropPromptVariants(db, sessionId, input.messageId)
    dropCheckpointsFrom(sessionId, row.seq + 1)

    if (cutRow?.cutoff) {
      dropChildActivitySince(db, sessionId, cutRow.cutoff)
    }

    clampPruneBefore(db, sessionId, row.seq)
    dropPromptUpdatePast(db, sessionId, row.seq)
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
      .prepare('select seq, role, created_at from messages where id = ? and session_id = ?')
      .get(input.messageId, sessionId) as
      | { seq: number; role: string; created_at: string }
      | undefined

    if (!row || row.role !== 'user') {
      throw new AppError('chat.rollbackMissingPrompt')
    }

    db.prepare('delete from messages where session_id = ? and seq >= ?').run(sessionId, row.seq)
    // New messages reuse the seqs this cut freed; a boundary past them would prune them on arrival
    clampPruneBefore(db, sessionId, row.seq - 1)
    dropPromptUpdatePast(db, sessionId, row.seq - 1)
    dropCheckpointsFrom(sessionId, row.seq)
    dropChildActivitySince(db, sessionId, row.created_at)
    touchSession(db, sessionId)
    dropStaleCompaction(db, sessionId)
  })

type StartSessionInput = {
  id: string
  containerId: string
  /** null is the built-in behaviour. */
  agentId?: string | null
  squadId?: string | null
  parentSessionId?: string
  parentToolCallId?: string
  subagentName?: string
  subagentRole?: string
  title?: string
  systemPrompt?: string
  toolNames?: readonly string[]
  agentTools?: AgentToolSnapshot
  model: ChatModelRef
  effort: ChatEffortLevel
  prompt: string
  display?: string
  images?: readonly ChatImage[]
  sessionRefs?: readonly ChatSessionRef[]
  agentRefs?: readonly ChatAgentRef[]
  internal?: boolean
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
         (id, container_id, agent_id, squad_id, title, title_auto, created_at, updated_at, provider_id, model_id,
          effort, parent_session_id, parent_tool_call_id, subagent_name, subagent_role,
          system_prompt, tool_names, agent_tools)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      liveContainerId(db, assertContainerId(input.containerId)),
      input.agentId ?? null,
      input.squadId ?? null,
      input.title ?? '',
      0,
      now,
      now,
      input.model.providerId,
      input.model.modelId,
      input.effort,
      input.parentSessionId ? assertSessionId(input.parentSessionId) : null,
      input.parentToolCallId ?? null,
      input.subagentName ?? null,
      input.subagentRole ?? null,
      input.systemPrompt ?? null,
      input.toolNames ? JSON.stringify(input.toolNames) : null,
      input.agentTools ? JSON.stringify(input.agentTools) : null,
    )

    const begun = beginRunIn(db, {
      sessionId: id,
      runId: input.runId,
      owner: input.owner,
      replyId: input.replyId,
      prompt: input.prompt,
      ...(input.display ? { display: input.display } : {}),
      ...(input.images ? { images: input.images } : {}),
      ...(input.sessionRefs?.length ? { sessionRefs: input.sessionRefs } : {}),
      ...(input.agentRefs?.length ? { agentRefs: input.agentRefs } : {}),
      ...(input.internal ? { internal: true } : {}),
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

    const meta = messageMetaOf('assistant', parts)
    const partsJson = storeParts(db, messageId, parts, 'merge')

    db.prepare(
      `update messages
          set parts = ?, parts_len = length(?), shown_len = ?, toc_preview = ?, image_count = ?, tool_call_count = ?
        where id = ?`,
    ).run(
      partsJson,
      partsJson,
      meta.shownLen,
      meta.tocPreview,
      meta.imageCount,
      meta.toolCallCount,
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
  /** The model hit its output token limit mid-reply. */
  truncated?: boolean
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

    clearToolIntents(input.runId, db)

    const now = new Date().toISOString()
    const stopped = input.outcome === 'aborted'

    if (input.parts?.length || input.error) {
      const parts = input.parts?.length ? input.parts : []
      const meta = messageMetaOf('assistant', parts)
      const partsJson = storeParts(db, run.message_id, parts, 'merge')

      db.prepare(
        `update messages set parts = ?, parts_len = length(?), transcript = ?, error = ?, interrupted = 0, stopped = ?,
             truncated = ?,
             input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,
             total_tokens = ?, context_breakdown = ?, usage_totals = ?, duration_ms = ?,
             response_ms = ?, ttft_ms = ?, finished = 1,
             shown_len = ?, toc_preview = ?, image_count = ?, tool_call_count = ?
           where id = ? and session_id = ?`,
      ).run(
        partsJson,
        partsJson,
        input.transcript ?? null,
        input.error ?? null,
        stopped ? 1 : 0,
        input.truncated ? 1 : 0,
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
        meta.shownLen,
        meta.tocPreview,
        meta.imageCount,
        meta.toolCallCount,
        run.message_id,
        run.session_id,
      )
    } else if (restoreArchivedReply(db, run)) {
    } else if (stopped) {
      // Nothing was said, but the reader still has to see that the prompt was stopped
      db.prepare(
        'update messages set stopped = 1, truncated = 0, finished = 1, interrupted = 0 where id = ? and session_id = ?',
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

export const maxCodemodeStoreKeys = 200
export const maxCodemodeStoreValueBytes = 256 * 1024
const maxCodemodeStoreTotalBytes = 2 * 1024 * 1024

export const readCodemodeStore = (sessionId: string): Record<string, unknown> => {
  const rows = chatDatabase()
    .prepare('select key, value from codemode_store where session_id = ?')
    .all(assertSessionId(sessionId)) as { key: string; value: string }[]
  const result: Record<string, unknown> = {}

  for (const row of rows) {
    try {
      result[row.key] = JSON.parse(row.value)
    } catch {
      // Skip malformed rows rather than blocking script execution.
    }
  }

  return result
}

export const applyCodemodeStoreWrites = (
  sessionId: string,
  writes: { set: Record<string, unknown>; delete: readonly string[] },
): void =>
  transaction(() => {
    const db = chatDatabase()
    const id = assertSessionId(sessionId)
    const del = db.prepare('delete from codemode_store where session_id = ? and key = ?')

    for (const key of writes.delete) {
      del.run(id, key)
    }

    const entries = Object.entries(writes.set)

    if (entries.length === 0) {
      return
    }

    const serialized: [string, string, number][] = []

    for (const [key, value] of entries) {
      if (typeof key !== 'string' || key.length === 0 || key.length > 256) {
        throw new Error(`Invalid codemode store key: ${String(key)}`)
      }

      const json = JSON.stringify(value)

      if (json === undefined) {
        throw new Error(`Codemode store value for "${key}" is not JSON-serializable`)
      }

      const bytes = Buffer.byteLength(json, 'utf-8')

      if (bytes > maxCodemodeStoreValueBytes) {
        throw new Error(
          `Codemode store value for "${key}" exceeds ${maxCodemodeStoreValueBytes} bytes (${bytes} bytes)`,
        )
      }

      serialized.push([key, json, bytes])
    }

    const existingRows = db
      .prepare(
        'select key, length(cast(value as blob)) as bytes from codemode_store where session_id = ?',
      )
      .all(id) as { key: string; bytes: number }[]
    const sizes = new Map(existingRows.map((row) => [row.key, row.bytes]))

    for (const [key, , bytes] of serialized) {
      sizes.set(key, bytes)
    }

    if (sizes.size > maxCodemodeStoreKeys) {
      throw new Error(
        `Codemode store limit exceeded: at most ${maxCodemodeStoreKeys} keys per conversation`,
      )
    }

    let totalBytes = 0

    for (const size of sizes.values()) {
      totalBytes += size
    }

    if (totalBytes > maxCodemodeStoreTotalBytes) {
      throw new Error(
        `Codemode store limit exceeded: total size ${totalBytes} bytes exceeds ${maxCodemodeStoreTotalBytes} bytes`,
      )
    }

    const now = new Date().toISOString()
    const upsert = db.prepare(
      `insert into codemode_store (session_id, key, value, updated_at)
       values (?, ?, ?, ?)
       on conflict (session_id, key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    )

    for (const [key, json] of serialized) {
      upsert.run(id, key, json, now)
    }
  })
