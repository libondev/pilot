import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dataDir } from '../storage/json-file.js'
import { chatEffortLevels, defaultChatContainerId } from './chat.js'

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
  prune_before_seq         integer
`

export const sessionsColumns =
  'id, title, title_auto, created_at, updated_at, archived_at, run_status, unread, provider_id, model_id, effort, container_id, agent_id, todos, system_prompt, prompt_stamp, tool_names, agent_tools, context_summary, context_compacted_seq, context_compacted_at, context_estimated_tokens, prune_before_seq'

export const messagesColumns =
  'id, session_id, seq, role, provider_id, model_id, parts, created_at, error, interrupted, stopped, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, context_breakdown, usage_totals, duration_ms, response_ms, ttft_ms, finished, variant_index, variant_count, transcript, display'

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
  model       text,
  created_at  text not null,
  updated_at  text not null
) strict;

create index if not exists drafts_by_updated on drafts (updated_at);

-- Prompts waiting for a run to end. position 0 is the front, which is what the run's end sends; the
-- cascade is why a queue does not outlive the session it was queued in.
create table if not exists queued_prompts (
  session_id text    not null references sessions (id) on delete cascade,
  id         text    not null,
  position   integer not null,
  text       text    not null,
  display    text,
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
create table if not exists checkpoint_files (
  checkpoint_id text    not null references checkpoints (id) on delete cascade,
  connection_id text    not null,
  path          text    not null,
  mode          integer,
  before_hash   text,
  after_hash    text,
  primary key (checkpoint_id, connection_id, path)
) strict;

-- Content addressed: the triggers below keep 'refs', so dropping the last checkpoint that names a blob
-- releases it without a sweep.
create table if not exists snapshot_blobs (
  hash       text    primary key,
  size       integer not null,
  refs       integer not null default 0,
  created_at text    not null
) strict;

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

const connect = (file: string) => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })

  const db = new DatabaseSync(file)

  // WAL + synchronous=normal is crash-safe and avoids main-thread fsync stalls on every commit.
  db.exec('pragma journal_mode = wal')
  db.exec('pragma synchronous = normal')
  db.exec('pragma foreign_keys = on')
  db.exec('pragma busy_timeout = 5000')
  // Set before the first table, which is the only time SQLite accepts the mode without a rewrite.
  db.exec('pragma auto_vacuum = incremental')

  db.exec(schema)
  seedDefaultContainer(db)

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
