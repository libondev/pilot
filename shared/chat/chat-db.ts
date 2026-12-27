import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type PrepareOptions, type StatementSync } from 'node:sqlite'
import { dataDir } from '../storage/json-file.js'
import {
  chatEffortLevels,
  defaultChatContainerId,
  messageMetaOf,
  parseChatParts,
  type ChatRole,
} from './chat.js'

/**
 * One database file replaces the directory of JSON files; SQLite because a crashed run has to be
 * recovered from rows written together, which needs a transaction.
 */

// The level list lives in shared/chat/chat.ts and SQL cannot reference it, so the CHECK is built from it.
const effortCheckValues = chatEffortLevels.map((level) => `'${level}'`).join(', ')

const containersBody = `
  id         text not null primary key,
  kind       text not null check (kind in ('default', 'folder', 'workspace', 'group')),
  name       text not null,
  roots      text not null,
  file       text,
  created_at text not null,
  updated_at text not null
`

const sessionsBody = `
  id          text    primary key,
  title       text    not null,
  -- 1 while the title is still the one this app generated; a rename clears it.
  title_auto  integer not null default 0,
  created_at  text    not null,
  updated_at  text    not null,
  archived_at text,
  -- The last run's outcome, null before the first reply. Kept apart from the unread flag: an outcome
  -- says nothing about whether the reply was seen.
  run_status  text    check (run_status in ('done', 'error', 'interrupted')),
  unread      integer not null default 0,
  provider_id text    not null,
  model_id    text    not null,
  effort      text    not null default 'off'
                      check (effort in (${effortCheckValues})),
  container_id text,
  -- Null is the built-in behaviour. The id only names the preset: what it resolved to is frozen in
  -- agent_tools.
  agent_id    text,
  squad_id    text,
  todos       text,
  -- Frozen so every turn sends the same prefix: providers cache it, and a prompt rebuilt per turn loses
  -- the cache.
  system_prompt text,
  prompt_stamp text,
  tool_names text,
  -- For an agent: the per-tool modes and the allowlist; frozen so an edit cannot change a cached prefix.
  agent_tools text,
  -- The compaction record: the summary chain as JSON, the last seq it covers, when its newest segment
  -- was made, and the estimate after it. All null when never compacted; messages stay either way.
  context_summary          text,
  context_compacted_seq    integer,
  context_compacted_at     text,
  context_estimated_tokens integer,
  -- The last message whose tool output is replaced on replay. Kept so the rewrite stays put: moving it
  -- would change bytes mid-prompt and end the cached prefix.
  prune_before_seq         integer,
  -- Session-level side calls (titles, follow-up suggestions) that belong to no reply.
  side_usage_totals        text,
  -- Child subagent linkage; null for top-level user conversations.
  parent_session_id        text references sessions (id) on delete cascade,
  parent_tool_call_id      text,
  subagent_name            text,
  subagent_role            text
`

export const sessionsColumns =
  'id, title, title_auto, created_at, updated_at, archived_at, run_status, unread, provider_id, model_id, effort, container_id, agent_id, squad_id, todos, system_prompt, prompt_stamp, tool_names, agent_tools, context_summary, context_compacted_seq, context_compacted_at, context_estimated_tokens, prune_before_seq'

export const messagesColumns =
  'id, session_id, seq, role, provider_id, model_id, parts, created_at, error, interrupted, stopped, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, context_breakdown, usage_totals, duration_ms, response_ms, ttft_ms, finished, variant_index, variant_count, transcript, display'

const checkpointFilesBody = `
  checkpoint_id text    not null references checkpoints (id) on delete cascade,
  connection_id text    not null,
  path          text    not null,
  mode          integer,
  before_hash   text,
  after_hash    text,
  primary key (checkpoint_id, connection_id, path)
`

const checkpointFilesTriggers = `
create trigger if not exists snapshot_blob_kept after insert on checkpoint_files
when new.before_hash is not null
begin
  update snapshot_blobs set refs = refs + 1 where hash = new.before_hash;
end;

create trigger if not exists snapshot_blob_released after delete on checkpoint_files
when old.before_hash is not null
begin
  update snapshot_blobs set refs = refs - 1 where hash = old.before_hash;
end;
`

const schema = `
-- Connections other than the built-in local one; credentials stay in the credential store.
create table if not exists connections (
  id         text not null primary key,
  kind       text not null check (kind in ('local', 'wsl', 'ssh', 'codespace')),
  name       text not null,
  config     text not null,
  created_at text not null,
  updated_at text not null
) strict;

create table if not exists containers (${containersBody}) strict;

-- The same workspace opened twice must be the same container, so the identity is the path, not the row.
create unique index if not exists containers_by_file on containers (file) where file is not null;

create table if not exists sessions (${sessionsBody}) strict;

create table if not exists messages (
  id                 text    primary key,
  session_id         text    not null references sessions (id) on delete cascade,
  seq                integer not null,
  role               text    not null check (role in ('user', 'assistant')),
  provider_id        text,
  model_id           text,
  parts              text,
  -- length(parts) kept in-row by trigger: reading it otherwise walks every overflow page.
  parts_len          integer,
  -- In-row display/outline metadata maintained on write so view reads skip overflow parts blobs.
  shown_len          integer,
  toc_preview        text,
  image_count        integer,
  tool_call_count    integer,
  created_at         text    not null,
  error              text,
  interrupted        integer not null default 0,
  -- Set when the user stopped the run: the reply above may be empty, and still has its place here
  stopped            integer not null default 0,
  input_tokens       integer,
  output_tokens      integer,
  cache_read_tokens  integer,
  cache_write_tokens integer,
  total_tokens       integer,
  context_breakdown  text,
  -- Every request the reply made, JSON; the columns above hold the last request alone.
  usage_totals       text,
  -- 0 while a run is still writing: a request rebuilt at any moment is the whole conversation
  finished           integer not null default 1,
  duration_ms        integer,
  -- The endpoint's time for this reply's requests, tool runs excluded; divides their output tokens
  response_ms        integer,
  ttft_ms            integer,
  variant_index      integer not null default 0,
  variant_count      integer not null default 1,
  -- A read replays this column instead of rebuilding from the parts, so cached bytes cannot drift.
  transcript         text,
  display            text,
  unique (session_id, seq)
) strict;

create index if not exists messages_by_session on messages (session_id, seq);

-- The answers a regenerate or a version switch replaced.
create table if not exists reply_variants (
  session_id    text    not null references sessions (id) on delete cascade,
  prompt_id     text    not null references messages (id) on delete cascade,
  variant_index integer not null,
  variant_count integer not null,
  archived_at   text    not null,
  snapshot      text    not null,
  primary key (session_id, prompt_id, variant_index)
) strict;

-- The same reply id survives a version switch. Each inherited version can accrue new requests.
create table if not exists copied_usage (
  message_id    text not null references messages (id) on delete cascade,
  variant_index integer not null,
  input         integer not null,
  output        integer not null,
  cache_read    integer not null,
  cache_write   integer not null,
  request_count integer not null,
  primary key (message_id, variant_index)
) strict;

-- Picture bytes, keyed by the part that names them: the parts JSON is rewritten whole on every snapshot.
-- A copy keeps the part ids.
create table if not exists message_images (
  message_id text not null references messages (id) on delete cascade,
  part_id    text not null,
  mime_type  text not null,
  bytes      blob not null,
  primary key (message_id, part_id)
) strict;

-- The lease a run holds while it writes, owned by the instance (a main process) that started it.
-- owner names a row in instances; only a dead owner's lease is recoverable.
create table if not exists runs (
  id         text primary key,
  session_id text not null references sessions (id) on delete cascade,
  message_id text not null,
  owner      text not null,
  started_at text not null,
  ended_at   text
) strict;

create index if not exists runs_open on runs (ended_at) where ended_at is null;

-- One conversation has one live turn at a time, across every process sharing this database.
create unique index if not exists runs_by_session on runs (session_id) where ended_at is null;

-- One row per top-level tool call from the moment its batch starts running. A crash leaves the rows
-- behind; recovery uses them to tell a call that never started from one that may have taken effect,
-- and whether running it again is safe.
create table if not exists tool_intents (
  run_id     text not null,
  message_id text not null references messages (id) on delete cascade,
  call_id    text not null,
  tool_name  text not null,
  replay     text not null check (replay in ('safe', 'unsafe')),
  started_at text not null,
  primary key (message_id, call_id)
) strict;

create index if not exists tool_intents_by_run on tool_intents (run_id);

-- Fingerprints of the system prompt's editable sections as the frozen prompt was built, plus the
-- context update the next request appends when they moved since. The frozen prompt stays untouched.
create table if not exists prompt_state (
  session_id text not null primary key references sessions (id) on delete cascade,
  inputs     text not null,
  updates    text
) strict;

-- A pause the user has not answered yet. It outlives the run that asked so the answer still reaches
-- the conversation after a restart; cleared as the pause settles or the next run starts.
create table if not exists pauses (
  request_id text not null primary key,
  session_id text not null references sessions (id) on delete cascade,
  message_id text not null references messages (id) on delete cascade,
  kind       text not null check (kind in ('question', 'approval')),
  call_id    text,
  payload    text not null,
  scope      text,
  created_at text not null
) strict;

create index if not exists pauses_by_session on pauses (session_id, created_at);

-- One row per process instance that has this database open. A heartbeat is refreshed while it lives,
-- so a lease whose owner row is gone or stale belonged to a process that is no longer running.
create table if not exists instances (
  id           text    primary key,
  pid          integer not null,
  heartbeat_at text    not null
) strict;

-- A conversation's unsent text, and a New chat's box. Keyed by the draft id the renderer keeps per
-- workspace, so it is reachable from there and never listed.
create table if not exists drafts (
  id          text primary key,
  container_id text,
  html        text not null default '',
  agent_id    text,
  squad_id    text,
  model       text,
  created_at  text not null,
  updated_at  text not null
) strict;

create index if not exists drafts_by_updated on drafts (updated_at);

-- Prompts waiting for a run to end. position 0 is the front, which is what the run's end sends; the
-- cascade is why a queue does not outlive the session it was queued in.
create table if not exists queued_prompts (
  session_id   text    not null references sessions (id) on delete cascade,
  id           text    not null,
  position     integer not null,
  text         text    not null,
  display      text,
  session_refs text,
  -- 'steer' joins the reply in flight at its next boundary, 'followUp' waits for the run to end
  mode         text    not null default 'followUp',
  primary key (session_id, id)
) strict;

create index if not exists queued_prompts_by_position on queued_prompts (session_id, position);

-- Bytes apart from the rows a reorder rewrites whole, the same split message_images makes.
create table if not exists queued_prompt_images (
  session_id text    not null,
  prompt_id  text    not null,
  position   integer not null,
  mime_type  text    not null,
  name       text,
  bytes      blob    not null,
  primary key (session_id, prompt_id, position),
  foreign key (session_id, prompt_id) references queued_prompts (session_id, id) on delete cascade
) strict;

-- One row per turn that changed files. seq is the prompt's seq, so a rollback finds every checkpoint to
-- undo and a cut removes them with the messages.
create table if not exists checkpoints (
  id         text    primary key,
  session_id text    not null references sessions (id) on delete cascade,
  seq        integer not null,
  created_at text    not null
) strict;

create index if not exists checkpoints_by_session on checkpoints (session_id, seq);

-- before_hash null means the file did not exist, so a rollback deletes it; after_hash decides whether
-- something else touched it since.
create table if not exists checkpoint_files (${checkpointFilesBody}) strict;

-- Content addressed: the triggers below keep 'refs', so dropping the last checkpoint that names a blob
-- releases it without a sweep.
create table if not exists snapshot_blobs (
  hash       text    primary key,
  size       integer not null,
  refs       integer not null default 0,
  created_at text    not null
) strict;

-- Per-conversation key-value storage exposed to codemode scripts via store()/load().
create table if not exists codemode_store (
  session_id text not null references sessions (id) on delete cascade,
  key        text not null,
  value      text not null,
  updated_at text not null,
  primary key (session_id, key)
) strict;

-- Shared scratchpad notes scoped to a squad's root conversation.
create table if not exists squad_notes (
  session_id      text not null references sessions (id) on delete cascade,
  name            text not null,
  content         text not null,
  author_agent_id text,
  author_name     text not null default '',
  updated_at      text not null,
  primary key (session_id, name)
) strict;

-- Append-only squad feed scoped to a squad's root conversation.
create table if not exists squad_board (
  id                text    primary key,
  session_id        text    not null references sessions (id) on delete cascade,
  seq               integer not null,
  author_session_id text,
  author_agent_id   text,
  author_name       text    not null default '',
  kind              text    not null check (kind in ('dispatch', 'update', 'result', 'error', 'note')),
  body              text    not null,
  mentions          text,
  thread_id         text,
  target_agent_id   text,
  reply_to_seq      integer,
  created_at        text    not null,
  unique (session_id, seq)
) strict;

create index if not exists squad_board_by_session on squad_board (session_id, seq);

${checkpointFilesTriggers}
`

let connection: DatabaseSync | undefined
let connectionFile: string | undefined

const databaseFile = () => path.join(dataDir(), 'sessions.db')

/** Every conversation belongs to a container; a fresh database starts with the default one. */
const seedDefaultContainer = (db: DatabaseSync) => {
  const now = new Date().toISOString()

  db.prepare(
    `insert or ignore into containers (id, kind, name, roots, file, created_at, updated_at)
     values (?, 'default', 'Default workspace', '[]', null, ?, ?)`,
  ).run(defaultChatContainerId, now, now)
}

/** Pages left on the free list before a reclaim is worth its own write. Each is 4 KiB by default. */
const reclaimMinPages = 256

/** Hands free pages back to the file; only worthwhile once a few hundred have piled up. */
export const reclaimSpace = () => {
  const db = chatDatabase()
  const free = db.prepare('pragma freelist_count').get() as { freelist_count: number } | undefined

  if ((free?.freelist_count ?? 0) < reclaimMinPages) {
    return
  }

  db.exec('pragma incremental_vacuum')
  // The pages go to the end of the file, which only gets shorter once the log is folded back into it
  db.exec('pragma wal_checkpoint(truncate)')
}

const ensureQueuedPromptColumns = (db: DatabaseSync) => {
  const columns = db.prepare('pragma table_info(queued_prompts)').all() as { name: string }[]

  if (!columns.some((column) => column.name === 'session_refs')) {
    db.exec('alter table queued_prompts add column session_refs text')
  }

  if (!columns.some((column) => column.name === 'mode')) {
    db.exec("alter table queued_prompts add column mode text not null default 'followUp'")
  }
}

const ensureSessionSideUsageColumn = (db: DatabaseSync) => {
  const columns = db.prepare('pragma table_info(sessions)').all() as { name: string }[]

  if (!columns.some((column) => column.name === 'side_usage_totals')) {
    db.exec('alter table sessions add column side_usage_totals text')
  }
}

const ensureSessionSubagentColumns = (db: DatabaseSync) => {
  const columns = db.prepare('pragma table_info(sessions)').all() as { name: string }[]

  if (!columns.some((column) => column.name === 'parent_session_id')) {
    db.exec(
      'alter table sessions add column parent_session_id text references sessions (id) on delete cascade',
    )
  }

  if (!columns.some((column) => column.name === 'parent_tool_call_id')) {
    db.exec('alter table sessions add column parent_tool_call_id text')
  }

  if (!columns.some((column) => column.name === 'squad_id')) {
    db.exec('alter table sessions add column squad_id text')
  }

  if (!columns.some((column) => column.name === 'subagent_name')) {
    db.exec('alter table sessions add column subagent_name text')
  }

  if (!columns.some((column) => column.name === 'subagent_role')) {
    db.exec('alter table sessions add column subagent_role text')
  }

  const draftColumns = db.prepare('pragma table_info(drafts)').all() as { name: string }[]

  if (!draftColumns.some((column) => column.name === 'squad_id')) {
    db.exec('alter table drafts add column squad_id text')
  }

  const boardColumns = db.prepare('pragma table_info(squad_board)').all() as { name: string }[]

  if (!boardColumns.some((column) => column.name === 'mentions')) {
    db.exec('alter table squad_board add column mentions text')
  }

  if (!boardColumns.some((column) => column.name === 'thread_id')) {
    db.exec('alter table squad_board add column thread_id text')
  }

  if (!boardColumns.some((column) => column.name === 'target_agent_id')) {
    db.exec('alter table squad_board add column target_agent_id text')
  }

  if (!boardColumns.some((column) => column.name === 'reply_to_seq')) {
    db.exec('alter table squad_board add column reply_to_seq integer')
  }

  db.exec(
    `create index if not exists sessions_by_parent
       on sessions (parent_session_id, created_at, id)
       where parent_session_id is not null`,
  )
  db.exec(
    `create index if not exists sessions_root_by_updated
       on sessions (updated_at desc, created_at desc, id)
       where parent_session_id is null`,
  )
}

const ensureMessageMetaColumns = (db: DatabaseSync) => {
  const columns = db.prepare('pragma table_info(messages)').all() as { name: string }[]
  const names = new Set(columns.map((column) => column.name))

  for (const [name, type] of [
    ['shown_len', 'integer'],
    ['toc_preview', 'text'],
    ['image_count', 'integer'],
    ['tool_call_count', 'integer'],
  ] as const) {
    if (!names.has(name)) {
      db.exec(`alter table messages add column ${name} ${type}`)
    }
  }

  const pending = db
    .prepare('select id, role, parts, display from messages where shown_len is null')
    .all() as { id: string; role: ChatRole; parts: string | null; display: string | null }[]

  if (pending.length === 0) {
    return
  }

  const update = db.prepare(
    'update messages set shown_len = ?, toc_preview = ?, image_count = ?, tool_call_count = ? where id = ?',
  )

  db.exec('begin immediate')

  try {
    for (const row of pending) {
      const meta = messageMetaOf(row.role, parseChatParts(row.parts) ?? [], row.display)
      update.run(meta.shownLen, meta.tocPreview, meta.imageCount, meta.toolCallCount, row.id)
    }

    db.exec('commit')
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

const ensureMessagePartsLenColumn = (db: DatabaseSync) => {
  const columns = db.prepare('pragma table_info(messages)').all() as { name: string }[]

  if (!columns.some((column) => column.name === 'parts_len')) {
    db.exec('alter table messages add column parts_len integer')
    db.exec('update messages set parts_len = length(parts) where parts is not null')
  }

  db.exec(
    `create trigger if not exists messages_parts_len_after_insert after insert on messages
     begin
       update messages set parts_len = length(new.parts) where id = new.id;
     end;
     create trigger if not exists messages_parts_len_after_update after update of parts on messages
     begin
       update messages set parts_len = length(new.parts) where id = new.id;
     end;`,
  )
}

const ensureCheckpointFilesTable = (db: DatabaseSync) => {
  const columns = db.prepare('pragma table_info(checkpoint_files)').all() as { name: string }[]
  const names = new Set(columns.map((column) => column.name))

  if (names.has('connection_id') && names.has('mode')) {
    return
  }

  const connectionExpr = names.has('connection_id') ? 'connection_id' : "'local'"
  const modeExpr = names.has('mode') ? 'mode' : 'null'

  db.exec('begin immediate')

  try {
    // Drop triggers before copying so existing rows do not double-count snapshot_blobs.refs.
    db.exec('drop trigger if exists snapshot_blob_kept')
    db.exec('drop trigger if exists snapshot_blob_released')
    db.exec(`create table checkpoint_files_new (${checkpointFilesBody}) strict`)
    db.exec(
      `insert into checkpoint_files_new (checkpoint_id, connection_id, path, mode, before_hash, after_hash)
       select checkpoint_id, ${connectionExpr}, path, ${modeExpr}, before_hash, after_hash
         from checkpoint_files`,
    )
    db.exec('drop table checkpoint_files')
    db.exec('alter table checkpoint_files_new rename to checkpoint_files')
    db.exec(checkpointFilesTriggers)
    db.exec('commit')
  } catch (error) {
    db.exec('rollback')
    throw error
  }
}

// Statements are compiled once per connection: every store write runs synchronously on the main
// thread, so re-preparing the same SQL on each call is wasted parsing. The cache is bounded because
// a few call sites build SQL from a condition instead of binding it.
class CachedDatabase extends DatabaseSync {
  private readonly statements = new Map<string, StatementSync>()

  override prepare(sql: string, options?: PrepareOptions): StatementSync {
    let statement = this.statements.get(sql)

    if (!statement) {
      if (this.statements.size >= 1024) {
        this.statements.clear()
      }

      statement = super.prepare(sql, options)
      this.statements.set(sql, statement)
    }

    return statement
  }
}

const CURRENT_SCHEMA_VERSION = 2

const connect = (file: string) => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })

  const db = new CachedDatabase(file)

  // WAL + synchronous=normal is crash-safe and avoids main-thread fsync stalls on every commit.
  db.exec('pragma journal_mode = wal')
  db.exec('pragma synchronous = normal')
  db.exec('pragma foreign_keys = on')
  db.exec('pragma busy_timeout = 5000')
  // Set before the first table, which is the only time SQLite accepts the mode without a rewrite.
  db.exec('pragma auto_vacuum = incremental')

  const { user_version: schemaVersion } = db.prepare('pragma user_version').get() as {
    user_version: number
  }

  if (schemaVersion < CURRENT_SCHEMA_VERSION) {
    db.exec(schema)
    ensureQueuedPromptColumns(db)
    ensureSessionSideUsageColumn(db)
    ensureSessionSubagentColumns(db)
    ensureMessagePartsLenColumn(db)
    ensureMessageMetaColumns(db)
    ensureCheckpointFilesTable(db)
    seedDefaultContainer(db)
    db.exec(`pragma user_version = ${CURRENT_SCHEMA_VERSION}`)
  }

  return db
}

/** The single connection the main process uses. Re-opened if the data directory changes. */
export const chatDatabase = (): DatabaseSync => {
  const file = databaseFile()

  if (connection && connectionFile === file) {
    return connection
  }

  connection?.close()
  connection = undefined

  const db = connect(file)
  connection = db
  connectionFile = file

  return db
}

export const closeChatDatabase = () => {
  connection?.close()
  connection = undefined
  connectionFile = undefined
}

let transactionDepth = 0
let savepointSeq = 0

/**
 * `begin immediate` takes the write lock up front, so the app and the CLI queue on the busy timeout
 * instead of one discovering the conflict halfway through. Nested calls join the outer transaction
 * as savepoints, so an inner failure rolls back only its own work.
 *
 * Callbacks must be synchronous: the depth counter is module-global, so an `await` inside one
 * would let another caller enter as a nested savepoint under the first's transaction. The type
 * already forbids returning a promise value; a callback that returns one anyway (or awaits and
 * then writes) is caught here as soon as its result is examined.
 */
export const transaction = <T>(work: () => T): T => {
  const db = chatDatabase()

  if (transactionDepth === 0 && db.isTransaction) {
    throw new Error('transaction(): connection is already in a transaction outside transaction()')
  }

  if (transactionDepth > 0) {
    const savepoint = `pilot_tx_${++savepointSeq}`

    db.exec(`savepoint ${savepoint}`)
    transactionDepth += 1

    try {
      const result = work()

      if (result instanceof Promise) {
        throw new Error('transaction(): callback returned a promise; callbacks must be synchronous')
      }

      db.exec(`release ${savepoint}`)

      return result
    } catch (error) {
      db.exec(`rollback to ${savepoint}`)
      db.exec(`release ${savepoint}`)

      throw error
    } finally {
      transactionDepth -= 1
    }
  }

  db.exec('begin immediate')
  transactionDepth = 1

  try {
    const result = work()

    if (result instanceof Promise) {
      throw new Error('transaction(): callback returned a promise; callbacks must be synchronous')
    }

    db.exec('commit')

    return result
  } catch (error) {
    db.exec('rollback')

    throw error
  } finally {
    transactionDepth = 0
  }
}
