import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { errorPayload } from '../core/app-error.js'
import { dataDir } from '../storage/json-file.js'
import { chatEffortLevels, defaultChatContainerId } from './chat.js'
import { canonicalPath, parseWorkspaceRoots } from './workspace-file.js'

/**
 * One database file replaces the directory of JSON files; SQLite because a crashed run has to be
 * recovered from rows written together, which needs a transaction. The old `sessions/*.json` files are
 * not imported and are left on disk untouched.
 */

const schemaVersion = 42

// The level list lives in shared/chat/chat.ts and SQL cannot reference it, so the CHECK is built from it.
const effortCheckValues = chatEffortLevels.map((level) => `'${level}'`).join(', ')

// Declared once, used twice: the schema creates the table from it and the group-kind rebuild recreates it.
const containersBody = `
  id         text not null primary key,
  kind       text not null check (kind in ('default', 'folder', 'workspace', 'group')),
  name       text not null,
  roots      text not null,
  file       text,
  created_at text not null,
  updated_at text not null
`

// `create table if not exists` never refreshes its effort CHECK, so a new level needs a rebuild from this.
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

// `insert ... select *` breaks once a column lands mid-table in the schema but at the end of an older
// database.
export const sessionsColumns =
  'id, title, title_auto, created_at, updated_at, archived_at, run_status, unread, provider_id, model_id, effort, container_id, agent_id, todos, system_prompt, prompt_stamp, tool_names, agent_tools, context_summary, context_compacted_seq, context_compacted_at, context_estimated_tokens, prune_before_seq'

export const messagesColumns =
  'id, session_id, seq, role, provider_id, model_id, parts, created_at, error, interrupted, stopped, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, context_breakdown, usage_totals, duration_ms, response_ms, ttft_ms, finished, variant_index, variant_count, transcript, display'

const schema = `
create table if not exists containers (${containersBody}) strict;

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

-- Picture bytes, keyed by the part that names them: the parts JSON is rewritten whole on every snapshot.
-- A copy keeps the part ids.
create table if not exists message_images (
  message_id text not null references messages (id) on delete cascade,
  part_id    text not null,
  mime_type  text not null,
  bytes      blob not null,
  primary key (message_id, part_id)
) strict;

-- The lease a run holds while it writes. Settled rows are pruned on startup, so an open row is the whole
-- recovery signal.
create table if not exists runs (
  id         text primary key,
  session_id text not null references sessions (id) on delete cascade,
  message_id text not null,
  started_at text not null,
  ended_at   text
) strict;

create index if not exists runs_open on runs (ended_at) where ended_at is null;

-- A conversation's unsent text, and a New chat's box. Keyed by the draft id the renderer keeps per
-- workspace, so it is reachable from there and never listed.
create table if not exists drafts (
  id          text primary key,
  html        text not null default '',
  agent_id    text,
  model       text,
  created_at  text not null,
  updated_at  text not null
) strict;

create index if not exists drafts_by_updated on drafts (updated_at);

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
  path          text    not null,
  before_hash   text,
  after_hash    text,
  primary key (checkpoint_id, path)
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

// `create table if not exists` never alters a table, so a column added to `schema` later is missing from
// older databases. `container_id` is nullable only because `alter table` cannot add a not-null column to
// a table with rows; the migration backfills it.
const addedColumns = [
  // 0 on rows written before titles could be generated, so no old conversation is renamed by a model.
  { table: 'sessions', column: 'title_auto', definition: 'integer not null default 0' },
  { table: 'sessions', column: 'archived_at', definition: 'text' },
  { table: 'sessions', column: 'container_id', definition: 'text' },
  {
    table: 'sessions',
    column: 'run_status',
    definition: `text check (run_status in ('done', 'error', 'interrupted'))`,
  },
  { table: 'sessions', column: 'unread', definition: 'integer not null default 0' },
  { table: 'drafts', column: 'container_id', definition: 'text' },
  { table: 'drafts', column: 'html', definition: "text not null default ''" },
  { table: 'sessions', column: 'agent_id', definition: 'text' },
  { table: 'drafts', column: 'agent_id', definition: 'text' },
  { table: 'drafts', column: 'model', definition: 'text' },
  { table: 'messages', column: 'parts', definition: 'text' },
  // The default is the migration: a conversation from before the slider existed never thinks.
  {
    table: 'sessions',
    column: 'effort',
    definition: `text not null default 'off' check (effort in (${effortCheckValues}))`,
  },
  { table: 'messages', column: 'duration_ms', definition: 'integer' },
  { table: 'messages', column: 'response_ms', definition: 'integer' },
  { table: 'messages', column: 'ttft_ms', definition: 'integer' },
  { table: 'messages', column: 'cache_read_tokens', definition: 'integer' },
  { table: 'messages', column: 'cache_write_tokens', definition: 'integer' },
  { table: 'messages', column: 'context_breakdown', definition: 'text' },
  { table: 'messages', column: 'usage_totals', definition: 'text' },
  { table: 'messages', column: 'provider_id', definition: 'text' },
  { table: 'messages', column: 'model_id', definition: 'text' },
  { table: 'messages', column: 'finished', definition: 'integer not null default 1' },
  { table: 'messages', column: 'variant_index', definition: 'integer not null default 0' },
  { table: 'messages', column: 'variant_count', definition: 'integer not null default 1' },
  { table: 'messages', column: 'stopped', definition: 'integer not null default 0' },
  { table: 'sessions', column: 'todos', definition: 'text' },
  { table: 'sessions', column: 'system_prompt', definition: 'text' },
  { table: 'sessions', column: 'prompt_stamp', definition: 'text' },
  { table: 'sessions', column: 'tool_names', definition: 'text' },
  // Null on every conversation that is not an agent's: its tool set follows the live toggles.
  { table: 'sessions', column: 'agent_tools', definition: 'text' },
  { table: 'sessions', column: 'context_summary', definition: 'text' },
  { table: 'sessions', column: 'context_compacted_seq', definition: 'integer' },
  { table: 'sessions', column: 'context_compacted_at', definition: 'text' },
  { table: 'sessions', column: 'context_estimated_tokens', definition: 'integer' },
  // Null on every conversation that never had a tool output pruned: it replays its outputs whole.
  { table: 'sessions', column: 'prune_before_seq', definition: 'integer' },
  { table: 'messages', column: 'transcript', definition: 'text' },
  { table: 'messages', column: 'display', definition: 'text' },
]

const missingColumns = (db: DatabaseSync) =>
  addedColumns.filter(({ table, column }) => {
    const columns = db.prepare(`pragma table_info(${table})`).all() as { name: string }[]

    return !columns.some((info) => info.name === column)
  })

// The columns the current schema owns; anything else in an old `sessions` table is a leftover the rebuild
// drops instead of copying.
const sessionColumnNames = new Set(sessionsColumns.split(',').map((name) => name.trim()))

const sessionsNeedRebuild = (db: DatabaseSync) => {
  const row = db
    .prepare("select sql from sqlite_master where type = 'table' and name = 'sessions'")
    .get() as { sql?: string } | undefined

  if (!row?.sql) {
    return false
  }

  // The effort CHECK is baked in at create time, so a level added to chatEffortLevels fails the
  // constraint until the table is rebuilt.
  if (!row.sql.includes(`check (effort in (${effortCheckValues}))`)) {
    return true
  }

  // A dropped column declared `not null` without a default would make every insert that omits it vanish
  // under `insert or ignore`; the copy leaves these behind.
  const columns = db.prepare('pragma table_info(sessions)').all() as { name: string }[]

  return columns.some((info) => !sessionColumnNames.has(info.name))
}

// The kind list is a CHECK too, so an older database is rebuilt to accept a group; a column the schema
// no longer has is why this looks at `pragma table_info`.
const containersColumns = 'id, kind, name, roots, file, created_at, updated_at'

const containerColumnNames = new Set(containersColumns.split(',').map((name) => name.trim()))
const containersNeedRebuild = (db: DatabaseSync) => {
  const row = db
    .prepare("select sql from sqlite_master where type = 'table' and name = 'containers'")
    .get() as { sql?: string } | undefined

  if (!row?.sql) {
    return false
  }

  if (!row.sql.includes("'group'")) {
    return true
  }

  const columns = db.prepare('pragma table_info(containers)').all() as { name: string }[]

  return columns.some((info) => !containerColumnNames.has(info.name))
}

// Runs after `migrate`. No table references containers, so only the unique indexes need restoring.
const rebuildContainers = (db: DatabaseSync) => {
  if (!containersNeedRebuild(db)) {
    return
  }

  db.exec('begin immediate')

  try {
    db.exec(`create table containers_new (${containersBody}) strict`)
    db.prepare(
      `insert into containers_new (${containersColumns})
       select id, case when kind = 'agent' then 'group' else kind end, name, roots, file,
              created_at, updated_at
         from containers`,
    ).run()
    db.exec('drop table containers')
    db.exec('alter table containers_new rename to containers')
    db.exec('commit')
  } catch (error) {
    db.exec('rollback')

    throw error
  }

  db.exec(schema)
}

// Foreign keys are dropped because a DROP TABLE with them enabled cascades into messages and runs.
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

// A workspace file can label its folders; folders are canonicalised so importing one again is idempotent.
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

/** Only rows that still look unmigrated are touched, so a second run cannot wipe a newer outcome. */
const splitRunStatus = (db: DatabaseSync) => {
  const columns = db.prepare('pragma table_info(sessions)').all() as { name: string }[]

  if (!columns.some((info) => info.name === 'status')) {
    return
  }

  db.exec(`update sessions set run_status = status, unread = 1
            where status in ('done', 'error', 'interrupted') and run_status is null`)
}

/** The mark is what the reader draws from, so `chat.aborted` becomes one here. */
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

  // Before the early return and outside the transaction: every statement is `if not exists`, so it is a
  // no-op on a complete database, and it heals a table added without a version bump.
  db.exec(schema)

  // The columns decide, not the version alone: a build can stamp the version without running its migration.
  if (current >= schemaVersion && !missingColumns(db).length) {
    return
  }

  db.exec('begin immediate')

  try {
    db.exec(schema)

    // Seeded before the backfill: every conversation that predates containers has to land in one.
    const now = new Date().toISOString()

    db.prepare(
      `insert or ignore into containers (id, kind, name, roots, file, created_at, updated_at)
       values (?, 'default', 'Default workspace', '[]', null, ?, ?)`,
    ).run(defaultChatContainerId, now, now)

    for (const { table, column, definition } of missingColumns(db)) {
      db.exec(`alter table ${table} add column ${column} ${definition}`)
    }

    // The rate no longer divides by the spans this column held, and an old value would be a lie.
    const messageColumns = db.prepare('pragma table_info(messages)').all() as { name: string }[]

    if (messageColumns.some((info) => info.name === 'decode_ms')) {
      db.exec('alter table messages drop column decode_ms')
    }

    // A reply lives in its own row from the first token, so these journals have nowhere to be ahead of.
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
 * The first call on an older database rewrites it once to switch on incremental mode; after that a
 * reclaim is cheap.
 */
export const reclaimSpace = () => {
  const db = chatDatabase()
  const free = db.prepare('pragma freelist_count').get() as { freelist_count: number } | undefined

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

  // WAL lets list reads run while a reply snapshot is being written. `synchronous = full` costs one
  // fsync per commit and buys the guarantee: a message reported as saved survives a power cut.
  db.exec('pragma journal_mode = wal')
  db.exec('pragma synchronous = full')
  db.exec('pragma foreign_keys = on')
  db.exec('pragma busy_timeout = 5000')

  migrate(db)
  rebuildContainers(db)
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
 * `begin immediate` takes the write lock up front, so the app and the CLI queue on the busy timeout
 * instead of one discovering the conflict halfway through.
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
