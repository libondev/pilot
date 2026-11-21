import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { errorPayload } from '../core/app-error.js'
import { dataDir } from '../storage/json-file.js'
import { chatEffortLevels, defaultChatContainerId } from './chat.js'
import { canonicalPath, parseWorkspaceRoots } from './workspace-file.js'

/**
 * One database file replaces the directory of JSON files. The two reasons it is SQLite rather than
 * JSON Lines: a crashed run has to be recovered from three rows written together (the user message,
 * the run lease, the snapshot chunks), which needs a transaction; and every message is a row, so a
 * future "read another conversation" tool is a query instead of a full scan of every file.
 *
 * The old `sessions/*.json` files are deliberately not imported: this schema does not carry the
 * previous format forward and nothing reads that directory any more. The files are left on disk
 * untouched, so they can still be inspected or deleted by hand.
 */

const schemaVersion = 40

// SQL cannot reference the TypeScript constant, so the check constraint is built from it: the level
// list is declared once in shared/chat/chat.ts, and the database agrees with the parser by
// construction rather than by two hand-kept copies. `default` is a stored effort like any other: it
// is what a conversation holds when the endpoint's own preset is wanted.
const effortCheckValues = chatEffortLevels.map((level) => `'${level}'`).join(', ')

// The sessions table body is declared once and used twice: the schema creates the table from it,
// and the effort-constraint rebuild below recreates the table from the same text, so the two copies
// cannot drift. `container_id` sits here rather than only in `addedColumns` so a rebuilt table has
// it from the start; the ALTER entry below stays for databases created before it existed.
const sessionsBody = `
  id          text    primary key,
  title       text    not null,
  created_at  text    not null,
  updated_at  text    not null,
  archived_at text,
  -- The last run's outcome, null before the first reply. Kept apart from the unread flag: an outcome
  -- says nothing about whether the reply was seen, and the old single column made "finished with an
  -- error" and "not opened yet" the same value. A run in flight is memory state, never stored.
  run_status  text    check (run_status in ('done', 'error', 'interrupted')),
  unread      integer not null default 0,
  provider_id text    not null,
  model_id    text    not null,
  effort      text    not null default 'off'
                      check (effort in (${effortCheckValues})),
  container_id text,
  -- The todoList tool's plan, as JSON; null on every conversation that never had one.
  todos       text,
  -- The system prompt this conversation started with, frozen so every turn sends the same prefix.
  -- Providers cache that prefix, and a prompt rebuilt per turn throws the cache away. Null until the
  -- first run stores one, and on conversations started before that was recorded.
  system_prompt text,
  -- Which build wrote that prompt; kept out of the text so the model never sees it.
  prompt_stamp text,
  -- The same for the tool declarations, as a JSON array in the order they were sent. A load appends
  -- to it; a toggle only reaches a new conversation.
  tool_names text,
  -- The current compaction point: the summary text, the last message seq it covers, when it was made
  -- and the context estimate right after it. All four are null on a conversation never compacted, and
  -- the raw messages stay in the table either way.
  context_summary          text,
  context_compacted_seq    integer,
  context_compacted_at     text,
  context_estimated_tokens integer,
  -- The last message whose tool output is replaced by a placeholder when the transcript is replayed.
  -- Kept so the rewrite stays put: moving it every turn would change bytes in the middle of the
  -- prompt, which ends a provider's cached prefix on every request.
  prune_before_seq         integer
`

// The copy statement names columns explicitly: an `insert ... select *` breaks once a column lands
// mid-table in the schema but sits at the end of an older database that got it via ALTER.
export const sessionsColumns =
  'id, title, created_at, updated_at, archived_at, run_status, unread, provider_id, model_id, effort, container_id, todos, system_prompt, prompt_stamp, tool_names, context_summary, context_compacted_seq, context_compacted_at, context_estimated_tokens, prune_before_seq'

// Shared by the live insert and the copy: a column added to the table has one list to join, not two.
export const messagesColumns =
  'id, session_id, seq, role, provider_id, model_id, parts, created_at, error, interrupted, stopped, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, context_breakdown, usage_totals, duration_ms, decode_ms, ttft_ms, finished, variant_index, variant_count, transcript, display'

const schema = `
create table if not exists containers (
  id         text not null primary key,
  kind       text not null check (kind in ('default', 'folder', 'workspace', 'agent')),
  name       text not null,
  roots      text not null,
  file       text,
  icon       text,
  created_at text not null,
  updated_at text not null
) strict;

-- The same workspace opened twice must be the same container, so the identity is the path, not the row.
create unique index if not exists containers_by_file on containers (file) where file is not null;
create unique index if not exists containers_by_folder on containers (roots) where kind = 'folder';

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
  -- Every request the reply made, JSON: their sums and each one's own usage; the columns above hold
  -- the last request alone.
  usage_totals       text,
  -- 0 while a run is still writing this reply: the row exists from the first token, so a request
  -- rebuilt at any moment is the whole conversation
  finished           integer not null default 1,
  -- The whole turn: from the prompt going out to the last request ending, so it counts the wait for
  -- the first token, every request and every tool call in between
  duration_ms        integer,
  -- Time spent writing text and thinking blocks, not the tool calls or gaps between them
  decode_ms          integer,
  -- The run's first request going out to its first output: the wait before the model says anything
  ttft_ms            integer,
  -- Which answer to this prompt the row holds, and how many answers exist. Only the selected one
  -- lives here; the others are snapshots in reply_variants.
  variant_index      integer not null default 0,
  variant_count      integer not null default 1,
  -- What this row contributed to every request, as the messages it actually sent: a prompt its own
  -- user turn, a reply its rounds with their tool results. A read replays this column instead of
  -- rebuilding messages from the parts, so the bytes a provider cached cannot drift from the bytes the
  -- next turn sends. Null on rows written before it existed, which replay their plain text.
  transcript         text,
  -- The prompt as the reader wrote it, when that differs from what was sent: a slash command keeps
  -- its shorthand on screen while parts holds the expansion the model reads. Null on every other
  -- row, and on every prompt written before the shorthand was kept.
  display            text,
  unique (session_id, seq)
) strict;

create index if not exists messages_by_session on messages (session_id, seq);

-- The answers a regenerate or a version switch replaced. Keyed by the prompt they answer rather
-- than by the message id, because regenerating still writes a new row: the prompt is what survives.
create table if not exists reply_variants (
  session_id    text    not null references sessions (id) on delete cascade,
  prompt_id     text    not null references messages (id) on delete cascade,
  variant_index integer not null,
  variant_count integer not null,
  archived_at   text    not null,
  snapshot      text    not null,
  primary key (session_id, prompt_id, variant_index)
) strict;

-- The bytes of the pictures a message carries, keyed by the part that names them. A row rather than
-- a field of the parts JSON: that column is rewritten whole on every snapshot, so a reply holding
-- megabytes of base64 would rewrite all of it once a second, and reading one picture would parse it.
-- A copy of a conversation keeps the part ids and only needs the message id rewritten.
create table if not exists message_images (
  message_id text not null references messages (id) on delete cascade,
  part_id    text not null,
  mime_type  text not null,
  bytes      blob not null,
  primary key (message_id, part_id)
) strict;

-- The lease a run holds while it writes its reply. Settled rows are pruned on startup, so after a
-- restart the table holds exactly the runs a process no longer running abandoned.
create table if not exists runs (
  id         text primary key,
  session_id text not null references sessions (id) on delete cascade,
  message_id text not null,
  started_at text not null,
  ended_at   text
) strict;

create index if not exists runs_open on runs (ended_at) where ended_at is null;

-- A conversation's unsent text, and a New chat's box before its first message. The row is keyed by
-- the draft id the renderer keeps per workspace, so it is reachable from there and never listed.
create table if not exists drafts (
  id          text primary key,
  -- The box's mention HTML: the whole draft, chips included. Empty means the box was empty.
  html        text not null default '',
  created_at  text not null,
  updated_at  text not null
) strict;

create index if not exists drafts_by_updated on drafts (updated_at);

-- One row per turn that changed files: the state of those files just before the turn ran. seq is the
-- prompt's seq, so a rollback to a message finds every checkpoint it has to undo, and a cut that
-- removes messages takes them with it.
create table if not exists checkpoints (
  id         text    primary key,
  session_id text    not null references sessions (id) on delete cascade,
  seq        integer not null,
  created_at text    not null
) strict;

create index if not exists checkpoints_by_session on checkpoints (session_id, seq);

-- before_hash names a blob under the snapshots folder; null means the file did not exist yet, so a
-- rollback deletes it. after_hash is the content the turn left behind, kept for the one thing a hash
-- can decide: whether the file was touched by something else since.
create table if not exists checkpoint_files (
  checkpoint_id text    not null references checkpoints (id) on delete cascade,
  path          text    not null,
  before_hash   text,
  after_hash    text,
  primary key (checkpoint_id, path)
) strict;

-- Content addressed: one row per distinct content, refs kept by the triggers below so deleting a
-- checkpoint nobody needs any more drops its blobs without a full sweep.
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

// `create table if not exists` never alters a table, so a column added to `schema` after the table
// shipped is missing from every database created before it.
// `container_id` is nullable only because `alter table` cannot add a not-null column to a table that
// already has rows; the migration backfills every row and every write sets it.
const addedColumns = [
  { table: 'sessions', column: 'archived_at', definition: 'text' },
  { table: 'sessions', column: 'container_id', definition: 'text' },
  // Split out of the old `status` column, which mixed the outcome with the read mark. Its values are
  // carried over by `splitRunStatus`; the column itself stays behind, unused, on databases that have
  // it, and a sessions rebuild drops it.
  {
    table: 'sessions',
    column: 'run_status',
    definition: `text check (run_status in ('done', 'error', 'interrupted'))`,
  },
  { table: 'sessions', column: 'unread', definition: 'integer not null default 0' },
  { table: 'drafts', column: 'container_id', definition: 'text' },
  { table: 'drafts', column: 'html', definition: "text not null default ''" },
  { table: 'containers', column: 'icon', definition: 'text' },
  // Null on every row written before parts existed; those messages render their plain text.
  { table: 'messages', column: 'parts', definition: 'text' },
  // The default is the migration: a conversation from before the slider existed never thinks.
  {
    table: 'sessions',
    column: 'effort',
    definition: `text not null default 'off' check (effort in (${effortCheckValues}))`,
  },
  // Null on every reply written before the duration was recorded.
  { table: 'messages', column: 'duration_ms', definition: 'integer' },
  // Null on every reply written before the decode clock was kept.
  { table: 'messages', column: 'decode_ms', definition: 'integer' },
  // Null on replies from before the wait for the first token was measured.
  { table: 'messages', column: 'ttft_ms', definition: 'integer' },
  { table: 'messages', column: 'cache_read_tokens', definition: 'integer' },
  { table: 'messages', column: 'cache_write_tokens', definition: 'integer' },
  // Null on every reply written before the prompt was split into its parts.
  { table: 'messages', column: 'context_breakdown', definition: 'text' },
  // Null on every reply written before all of its rounds were summed; the cache rate falls back to
  // the last request's columns for those.
  { table: 'messages', column: 'usage_totals', definition: 'text' },
  // Null on prompts, and on replies written before the model was stamped on them.
  { table: 'messages', column: 'provider_id', definition: 'text' },
  { table: 'messages', column: 'model_id', definition: 'text' },
  // Every row written before this column existed is a finished reply.
  { table: 'messages', column: 'finished', definition: 'integer not null default 1' },
  // Every reply written before versions existed is the only answer to its prompt.
  { table: 'messages', column: 'variant_index', definition: 'integer not null default 0' },
  { table: 'messages', column: 'variant_count', definition: 'integer not null default 1' },
  // Replies from before a stop was recorded keep showing as they did: nothing was stopped then.
  { table: 'messages', column: 'stopped', definition: 'integer not null default 0' },
  // Null on every conversation written before the todoList tool existed: no plan to show.
  { table: 'sessions', column: 'todos', definition: 'text' },
  // Null on every conversation that started before the prompt was frozen: its next turn stores one.
  { table: 'sessions', column: 'system_prompt', definition: 'text' },
  // Null on every conversation from before the stamp was tracked: its next run rebuilds the prompt.
  { table: 'sessions', column: 'prompt_stamp', definition: 'text' },
  // The same for the tool declarations, stored as a JSON array of names.
  { table: 'sessions', column: 'tool_names', definition: 'text' },
  // Null on every conversation that was never compacted: it replays its full history.
  { table: 'sessions', column: 'context_summary', definition: 'text' },
  { table: 'sessions', column: 'context_compacted_seq', definition: 'integer' },
  { table: 'sessions', column: 'context_compacted_at', definition: 'text' },
  { table: 'sessions', column: 'context_estimated_tokens', definition: 'integer' },
  // Null on every conversation that never had a tool output pruned: it replays its outputs whole.
  { table: 'sessions', column: 'prune_before_seq', definition: 'integer' },
  // Null on every row written before the sent messages were stored; those replay their plain text.
  { table: 'messages', column: 'transcript', definition: 'text' },
  // Null on every prompt written before the shorthand was kept: those show exactly what they sent.
  { table: 'messages', column: 'display', definition: 'text' },
]

const missingColumns = (db: DatabaseSync) =>
  addedColumns.filter(({ table, column }) => {
    const columns = db.prepare(`pragma table_info(${table})`).all() as { name: string }[]

    return !columns.some((info) => info.name === column)
  })

// The columns the current schema owns. Anything else still inside an old `sessions` table is a
// leftover the rebuild below drops instead of copying.
const sessionColumnNames = new Set(sessionsColumns.split(',').map((name) => name.trim()))

const sessionsNeedRebuild = (db: DatabaseSync) => {
  const row = db
    .prepare("select sql from sqlite_master where type = 'table' and name = 'sessions'")
    .get() as { sql?: string } | undefined

  if (!row?.sql) {
    return false
  }

  // The effort CHECK is baked in when the table is created: `create table if not exists` never
  // refreshes it, and the column already existing means no ALTER runs, so a level added to
  // chatEffortLevels stays invisible to every database created before it and inserting the new
  // level fails the constraint.
  if (!row.sql.includes(`check (effort in (${effortCheckValues}))`)) {
    return true
  }

  // A column the schema dropped is worse than dead weight: one declared `not null` without a default
  // makes every insert that omits it vanish under `insert or ignore`, and the row read back right
  // after that insert is missing — which surfaces as a conversation that does not exist. Nothing
  // reads these columns any more, so the copy leaves them behind.
  const columns = db.prepare('pragma table_info(sessions)').all() as { name: string }[]

  return columns.some((info) => !sessionColumnNames.has(info.name))
}

// Rebuilt rather than altered — runs after `migrate`, so every current column exists on both sides
// of the copy. Foreign keys are dropped for the rebuild because a DROP TABLE with them enabled runs
// an implicit delete whose cascade would take messages and runs with it.
const rebuildSessions = (db: DatabaseSync) => {
  if (!sessionsNeedRebuild(db)) {
    return
  }

  db.exec('pragma foreign_keys = off')

  try {
    db.exec('begin immediate')

    try {
      db.exec(`create table sessions_new (${sessionsBody}) strict`)
      db.prepare(
        `insert into sessions_new (${sessionsColumns}) select ${sessionsColumns} from sessions`,
      ).run()
      db.exec('drop table sessions')
      db.exec('alter table sessions_new rename to sessions')
      db.exec('commit')
    } catch (error) {
      db.exec('rollback')

      throw error
    }
  } finally {
    db.exec('pragma foreign_keys = on')
  }
}

// v5 stores each root as `{ path, name }` instead of a bare path: a workspace file can label its
// folders, and the label has to survive the import. Folders are canonicalised here too, so a
// workspace created before that rule existed is not duplicated by importing it again. Idempotent.
const upgradeRoots = (db: DatabaseSync) => {
  const rows = db.prepare('select id, kind, roots from containers').all() as {
    id: string
    kind: string
    roots: string
  }[]

  for (const row of rows) {
    let parsed: unknown

    try {
      parsed = JSON.parse(row.roots)
    } catch {
      continue
    }

    const roots = parseWorkspaceRoots(parsed)

    if (!roots.length) {
      continue
    }

    const next =
      row.kind === 'folder'
        ? roots.map((root) => ({ ...root, path: canonicalPath(root.path) }))
        : roots
    const encoded = JSON.stringify(next)

    if (encoded !== row.roots) {
      db.prepare('update containers set roots = ? where id = ?').run(encoded, row.id)
    }
  }
}

/**
 * Carries the old `status` column over to the two that replaced it. Only rows that still look
 * unmigrated are touched, so a second run cannot wipe a newer outcome; a `read` row carries no
 * outcome to recover and its flag is already 0.
 */
const splitRunStatus = (db: DatabaseSync) => {
  const columns = db.prepare('pragma table_info(sessions)').all() as { name: string }[]

  if (!columns.some((info) => info.name === 'status')) {
    return
  }

  db.exec(`update sessions set run_status = status, unread = 1
            where status in ('done', 'error', 'interrupted') and run_status is null`)
}

/**
 * Rows written before a stop had its own mark carry `chat.aborted` as their error. The mark is what
 * the reader draws from, so the code is turned into one here; every load would otherwise have to
 * parse an error for a row that was never a failure.
 */
const stopLegacyAbortedReplies = (db: DatabaseSync) => {
  const rows = db
    .prepare("select id, error from messages where error like '%chat.aborted%'")
    .all() as { id: string; error: string }[]

  for (const { id, error } of rows) {
    if (errorPayload(error)?.code === 'chat.aborted') {
      db.prepare('update messages set stopped = 1, error = null where id = ?').run(id)
    }
  }
}

const migrate = (db: DatabaseSync) => {
  const row = db.prepare('pragma user_version').get() as { user_version?: number } | undefined
  const current = Number(row?.user_version ?? 0)

  // Applied before the early return and outside the transaction on purpose: every statement in it is
  // `if not exists`, so it is a no-op on a database that already has everything — and it is the only
  // thing that heals a table added without a version bump. `missingColumns` covers columns; a new
  // table leaves no trace in `pragma table_info`, so relying on the version alone loses it silently.
  db.exec(schema)

  // The columns decide, not the version alone: a database stamped with the current version by a
  // build that shipped the schema without its migration still has to be repaired.
  if (current >= schemaVersion && !missingColumns(db).length) {
    return
  }

  db.exec('begin immediate')

  try {
    db.exec(schema)

    // Seeded before the backfill below: every conversation that predates containers has to land in
    // one that exists.
    const now = new Date().toISOString()

    db.prepare(
      `insert or ignore into containers (id, kind, name, roots, file, created_at, updated_at)
       values (?, 'default', 'Default workspace', '[]', null, ?, ?)`,
    ).run(defaultChatContainerId, now, now)

    for (const { table, column, definition } of missingColumns(db)) {
      db.exec(`alter table ${table} add column ${column} ${definition}`)
    }

    // A reply is written into its own row from the first token now, so the journal these two tables
    // held has nowhere to be ahead of — and a run interrupted by this upgrade loses at most its
    // in-flight snapshot
    db.exec('drop table if exists run_chunks')
    db.exec('drop table if exists run_parts')

    splitRunStatus(db)
    upgradeRoots(db)
    stopLegacyAbortedReplies(db)

    // Only rows written before containers existed leave these null; every write names one.
    db.prepare('update sessions set container_id = ? where container_id is null').run(
      defaultChatContainerId,
    )
    db.prepare('update drafts set container_id = ? where container_id is null').run(
      defaultChatContainerId,
    )

    db.exec(`pragma user_version = ${schemaVersion}`)
    db.exec('commit')
  } catch (error) {
    db.exec('rollback')

    throw error
  }
}

/** Pages left on the free list before a reclaim is worth its own write. Each is 4 KiB by default. */
const reclaimMinPages = 256

/**
 * Returns the pages of deleted rows to the file system. The first call on an older database rewrites
 * it once to switch on incremental mode — the same `vacuum` hands back every page already free.
 * After that a reclaim is cheap, and one below `reclaimMinPages` costs nothing at all.
 */
export const reclaimSpace = () => {
  const db = chatDatabase()
  const free = db.prepare('pragma freelist_count').get() as { freelist_count: number } | undefined

  // Below the threshold the write costs more than the pages are worth, whichever mode is on
  if ((free?.freelist_count ?? 0) < reclaimMinPages) {
    return
  }

  const mode = db.prepare('pragma auto_vacuum').get() as { auto_vacuum: number } | undefined

  if (mode?.auto_vacuum === 2) {
    db.exec('pragma incremental_vacuum')
  } else {
    // A file that never opted in has to be rewritten whole before it can hand pages back at all
    db.exec('pragma auto_vacuum = incremental')
    db.exec('vacuum')
  }

  // The pages go to the end of the file, which only gets shorter once the log is folded back into it
  db.exec('pragma wal_checkpoint(truncate)')
}

const connect = (file: string) => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })

  const db = new DatabaseSync(file)

  // WAL lets the renderer's list reads run while a run is appending chunks. `synchronous = full`
  // costs one fsync per commit and buys the guarantee this whole design exists for: a message that
  // was reported as saved is on disk after a power cut.
  db.exec('pragma journal_mode = wal')
  db.exec('pragma synchronous = full')
  db.exec('pragma foreign_keys = on')
  db.exec('pragma busy_timeout = 5000')

  migrate(db)
  rebuildSessions(db)

  return db
}

/** The single connection the main process uses. Re-opened if `PILOT_HOME` points somewhere else. */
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

/**
 * `begin immediate` takes the write lock up front: two writers (the app and the CLI) then queue on
 * the busy timeout instead of one of them discovering the conflict halfway through.
 */
export const transaction = <T>(work: () => T): T => {
  const db = chatDatabase()

  db.exec('begin immediate')

  try {
    const result = work()
    db.exec('commit')

    return result
  } catch (error) {
    db.exec('rollback')

    throw error
  }
}
