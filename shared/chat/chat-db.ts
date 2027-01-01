import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync, type PrepareOptions, type StatementSync } from 'node:sqlite'
import { dataDir } from '../storage/json-file.js'
import { chatEffortLevels, defaultChatContainerId } from './chat.js'

/**
 * One database file replaces the directory of JSON files; SQLite because a crashed run has to be
 * recovered from rows written together, which needs a transaction.
 */

// The level list lives in shared/chat/chat.ts and SQL cannot reference it, so the CHECK is built from it.
const effortCheckValues = chatEffortLevels.map((level) => `'${level}'`).join(', ')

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

create table if not exists containers (
  id         text not null primary key,
  kind       text not null check (kind in ('default', 'folder', 'workspace', 'group')),
  name       text not null,
  roots      text not null,
  file       text,
  created_at text not null,
  updated_at text not null
) strict;

-- The same workspace opened twice must be the same container, so the identity is the path, not the row.
create unique index if not exists containers_by_file on containers (file) where file is not null;

create table if not exists sessions (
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
  -- Session-level side calls (e.g. automatic titles) that belong to no reply.
  side_usage_totals        text,
  -- Child subagent linkage; null for top-level user conversations.
  parent_session_id        text references sessions (id) on delete cascade,
  parent_tool_call_id      text,
  subagent_name            text,
  subagent_role            text
) strict;

create index if not exists sessions_by_parent
  on sessions (parent_session_id, created_at, id)
  where parent_session_id is not null;

create index if not exists sessions_root_by_updated
  on sessions (updated_at desc, created_at desc, id)
  where parent_session_id is null;

create table if not exists messages (
  id                 text    primary key,
  session_id         text    not null references sessions (id) on delete cascade,
  seq                integer not null,
  role               text    not null check (role in ('user', 'assistant')),
  provider_id        text,
  model_id           text,
  -- length(parts) kept in-row by trigger: reading it otherwise walks every overflow page.
  parts_len          integer not null default 0,
  -- In-row display/outline metadata maintained on write so view reads skip overflow parts blobs.
  shown_len          integer not null default 0,
  toc_preview        text,
  image_count        integer not null default 0,
  tool_call_count    integer not null default 0,
  created_at         text    not null,
  error              text,
  interrupted        integer not null default 0,
  -- Set when the user stopped the run: the reply above may be empty, and still has its place here
  stopped            integer not null default 0,
  -- Set when the model hit its output token limit mid-reply
  truncated          integer not null default 0,
  input_tokens       integer,
  output_tokens      integer,
  cache_read_tokens  integer,
  cache_write_tokens integer,
  total_tokens       integer,
  -- 0 while a run is still writing: a request rebuilt at any moment is the whole conversation
  finished           integer not null default 1,
  duration_ms        integer,
  ttft_ms            integer,
  variant_index      integer not null default 0,
  variant_count      integer not null default 1,
  context_breakdown  text,
  -- Every request the reply made, JSON; the columns above hold the last request alone.
  usage_totals       text,
  display            text,
  -- Large columns stay at the end so lightweight reads avoid walking their overflow pages.
  parts              text,
  -- A read replays this column instead of rebuilding from the parts, so cached bytes cannot drift.
  transcript         text,
  unique (session_id, seq)
) strict;


create trigger if not exists messages_parts_len_after_insert after insert on messages
when new.parts_len is not coalesce(length(new.parts), 0)
begin
  update messages set parts_len = coalesce(length(new.parts), 0) where id = new.id;
end;

create trigger if not exists messages_parts_len_after_update after update of parts on messages
when new.parts_len is not coalesce(length(new.parts), 0)
begin
  update messages set parts_len = coalesce(length(new.parts), 0) where id = new.id;
end;


-- The answers a regenerate or a version switch replaced.
create table if not exists reply_variants (
  session_id    text    not null references sessions (id) on delete cascade,
  prompt_id     text    not null references messages (id) on delete cascade,
  variant_index integer not null,
  variant_count integer not null,
  archived_at   text    not null,
  provider_id   text,
  model_id      text,
  used_at       text,
  usage_totals  text,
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
-- update_seq is the last message seq the conversation held when the stored update was rendered.
create table if not exists prompt_state (
  session_id text not null primary key references sessions (id) on delete cascade,
  inputs     text not null,
  updates    text,
  update_seq integer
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
  agent_refs   text,
  -- 'steer' joins the reply in flight at its next boundary, 'followUp' waits for the run to end
  mode         text    not null default 'followUp',
  internal     integer not null default 0,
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

-- Per-conversation key-value storage exposed to codemode scripts via store()/load().
create table if not exists codemode_store (
  session_id text not null references sessions (id) on delete cascade,
  key        text not null,
  value      text not null,
  updated_at text not null,
  primary key (session_id, key)
) strict;

-- Shared scratchpad notes scoped to a conversation's root session.
create table if not exists shared_notes (
  session_id      text not null references sessions (id) on delete cascade,
  name            text not null,
  content         text not null,
  author_agent_id text,
  author_name     text not null default '',
  updated_at      text not null,
  primary key (session_id, name)
) strict;

-- Append-only shared feed scoped to a conversation's root session.
create table if not exists shared_board (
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
  files             text,
  outcome           text,
  created_at        text    not null,
  unique (session_id, seq)
) strict;

-- Structured shared task board scoped to a conversation's root session.
create table if not exists shared_tasks (
  session_id  text    not null references sessions (id) on delete cascade,
  id          integer not null,
  title       text    not null,
  description text    not null default '',
  status      text    not null default 'pending'
                      check (status in ('pending', 'in_progress', 'blocked', 'done')),
  owner       text,
  depends_on  text,
  files       text,
  note        text    not null default '',
  created_at  text    not null,
  updated_at  text    not null,
  primary key (session_id, id)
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

// Mapped into [1000, 0x7fffffff] so it never collides with historical small integer versions.
export const schemaFingerprint =
  (createHash('sha256').update(schema).digest().readUInt32BE(0) % 0x7fff0000) + 1000

export const sessionsColumns =
  'id, title, title_auto, created_at, updated_at, archived_at, run_status, unread, provider_id, model_id, effort, container_id, agent_id, squad_id, todos, system_prompt, prompt_stamp, tool_names, agent_tools, context_summary, context_compacted_seq, context_compacted_at, context_estimated_tokens, prune_before_seq'

export const messagesColumns =
  'id, session_id, seq, role, provider_id, model_id, parts, created_at, error, interrupted, stopped, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens, context_breakdown, usage_totals, duration_ms, ttft_ms, finished, variant_index, variant_count, transcript, display, truncated'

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

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`

const normalizeSql = (sql: string) => sql.replace(/\s+/g, ' ').trim()

const simpleIdentPattern = /^[a-z_][a-z0-9_]*$/i
const createTableNamePattern =
  /^\s*create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|[^\s(]+)/i
const sqlTokenPattern = /'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\/|"(?:""|[^"])*"|[A-Z]+|\s+/g
const sqlPunctPattern = /'(?:''|[^'])*'|\s*([(),])\s*|\s+/g

/**
 * Normalizes a `CREATE TABLE` DDL string for equality checks across SQLite's rewritten forms
 * (comments stripped, simple quoted identifiers unquoted, keywords lowercased, literals verbatim).
 */
const normalizeTableSql = (sql: string) =>
  sql
    .replace(sqlTokenPattern, (token) => {
      if (token[0] === "'") {
        return token
      }

      if (token[0] === '"') {
        const name = token.slice(1, -1).replaceAll('""', '"')

        return simpleIdentPattern.test(name) ? name.toLowerCase() : token
      }

      if (token[0] === '-' || token[0] === '/' || token.trim() === '') {
        return ' '
      }

      return token.toLowerCase()
    })
    .replace(sqlPunctPattern, (token, punct: string | undefined) =>
      token[0] === "'" ? token : (punct ?? ' '),
    )
    .trim()

const rewriteCreateTableName = (sql: string, tempName: string): string => {
  if (!createTableNamePattern.test(sql)) {
    throw new Error(`Could not rewrite CREATE TABLE header for "${tempName}"`)
  }

  return sql.replace(createTableNamePattern, `create table ${quoteIdent(tempName)}`)
}

type ColumnInfo = {
  name: string
  type: string
  notnull: number
  dflt_value: string | null
  pk: number
}

type SchemaObject = {
  name: string
  sql: string
}

type TableMigration = {
  allowPrimaryKeyChange?: boolean
  columnExpr?: (column: ColumnInfo, dbNames: ReadonlySet<string>) => string | undefined
}

// Column renames cannot be distinguished from drop+add automatically and require an entry here.
const tableMigrations: Record<string, TableMigration> = {
  checkpoint_files: {
    allowPrimaryKeyChange: true,
    columnExpr: (column, dbNames) =>
      column.name === 'connection_id' && !dbNames.has('connection_id') ? "'local'" : undefined,
  },
  messages: {
    columnExpr: (column, dbNames) => {
      if (column.name !== 'parts_len' || !dbNames.has('parts')) {
        return undefined
      }

      return dbNames.has('parts_len')
        ? 'coalesce("parts_len", length("parts"), 0)'
        : 'coalesce(length("parts"), 0)'
    },
  },
}

const columnDefSql = (column: ColumnInfo) => {
  const notNull = column.notnull ? ' not null' : ''
  const defaultClause = column.dflt_value !== null ? ` default ${column.dflt_value}` : ''

  return `${quoteIdent(column.name)} ${column.type}${notNull}${defaultClause}`
}

const alterAddColumnSql = (tableName: string, column: ColumnInfo) =>
  `alter table ${quoteIdent(tableName)} add column ${columnDefSql(column)}`

const canAlterAddColumns = (
  normalizedDbSql: string,
  missingColumns: readonly ColumnInfo[],
  normalizedRefSql: string,
): boolean => {
  const close = normalizedDbSql.lastIndexOf(')')

  if (close < 0) {
    return false
  }

  const appended = `, ${missingColumns.map(columnDefSql).join(', ')}`
  const candidate = `${normalizedDbSql.slice(0, close)}${appended}${normalizedDbSql.slice(close)}`

  return normalizeTableSql(candidate) === normalizedRefSql
}

const assertMigratableColumns = (
  tableName: string,
  refColumns: readonly ColumnInfo[],
  dbNames: ReadonlySet<string>,
  migration: TableMigration | undefined,
) => {
  for (const column of refColumns) {
    if (
      !dbNames.has(column.name) &&
      column.notnull === 1 &&
      column.dflt_value === null &&
      migration?.columnExpr?.(column, dbNames) === undefined
    ) {
      throw new Error(
        `Cannot automatically add NOT NULL column "${tableName}.${column.name}" without a default value`,
      )
    }
  }
}

const tableColumns = (db: DatabaseSync, name: string) =>
  db.prepare(`pragma table_info(${quoteIdent(name)})`).all() as ColumnInfo[]

const primaryKeyOf = (columns: readonly ColumnInfo[]) =>
  columns
    .filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((column) => column.name)

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index])

const schemaVersionOf = (db: DatabaseSync) =>
  (db.prepare('pragma user_version').get() as { user_version: number }).user_version

const schemaObjects = (db: DatabaseSync, type: 'table' | 'index' | 'trigger'): SchemaObject[] => {
  const filter =
    type === 'table' ? "and name not like 'sqlite_%' order by rowid" : 'and sql is not null'

  return db
    .prepare(`select name, sql from sqlite_master where type = ? ${filter}`)
    .all(type) as SchemaObject[]
}

const rebuildTable = (
  db: DatabaseSync,
  tableName: string,
  refTableSql: string,
  dbNames: ReadonlySet<string>,
  refColumns: readonly ColumnInfo[],
  migration: TableMigration | undefined,
) => {
  const selectColumns = refColumns.filter(
    (column) => dbNames.has(column.name) || migration?.columnExpr?.(column, dbNames) !== undefined,
  )
  const targetList = selectColumns.map((column) => quoteIdent(column.name)).join(', ')
  const selectList = selectColumns
    .map((column) => {
      const customExpr = migration?.columnExpr?.(column, dbNames)

      if (customExpr !== undefined) {
        return customExpr
      }

      const ident = quoteIdent(column.name)

      return column.notnull === 1 && column.dflt_value !== null
        ? `coalesce(${ident}, ${column.dflt_value})`
        : ident
    })
    .join(', ')
  const tempName = `${tableName}__rebuild`
  const createTempSql = rewriteCreateTableName(refTableSql, tempName)
  const tableTriggers = db
    .prepare("select name from sqlite_master where type = 'trigger' and tbl_name = ?")
    .all(tableName) as { name: string }[]

  // foreign_keys can only be toggled outside a transaction; SQLite otherwise cascades child deletes on drop.
  db.exec('pragma foreign_keys = off')

  try {
    db.exec('begin immediate')

    try {
      // Drop existing triggers before copying so side effects (e.g. snapshot_blobs.refs) do not fire twice.
      for (const trigger of tableTriggers) {
        db.exec(`drop trigger if exists ${quoteIdent(trigger.name)}`)
      }

      db.exec(`drop table if exists ${quoteIdent(tempName)}`)
      db.exec(createTempSql)

      if (selectColumns.length > 0) {
        db.exec(
          `insert into ${quoteIdent(tempName)} (${targetList})
           select ${selectList} from ${quoteIdent(tableName)}`,
        )
      }

      db.exec(`drop table ${quoteIdent(tableName)}`)
      db.exec(`alter table ${quoteIdent(tempName)} rename to ${quoteIdent(tableName)}`)

      const violations = db.prepare('pragma foreign_key_check').all()

      if (violations.length > 0) {
        throw new Error(
          `Foreign key check failed after rebuilding "${tableName}": ${violations.length}`,
        )
      }

      db.exec('commit')
    } catch (error) {
      db.exec('rollback')
      throw error
    }
  } finally {
    db.exec('pragma foreign_keys = on')
  }
}

const syncSchemaObjects = (db: DatabaseSync, ref: DatabaseSync, type: 'index' | 'trigger') => {
  const desired = schemaObjects(ref, type)
  const desiredMap = new Map(desired.map((object) => [object.name, normalizeSql(object.sql)]))
  const existing = schemaObjects(db, type)
  const existingMap = new Map(existing.map((object) => [object.name, normalizeSql(object.sql)]))

  for (const object of existing) {
    if (!desiredMap.has(object.name)) {
      db.exec(`drop ${type} if exists ${quoteIdent(object.name)}`)
    }
  }

  for (const object of desired) {
    if (existingMap.get(object.name) !== desiredMap.get(object.name)) {
      db.exec(`drop ${type} if exists ${quoteIdent(object.name)}`)
      db.exec(object.sql)
    }
  }
}

const syncSchema = (db: DatabaseSync) => {
  const ref = new DatabaseSync(':memory:')

  try {
    ref.exec(schema)

    const existingTableSql = new Map(
      schemaObjects(db, 'table').map((table) => [table.name, table.sql]),
    )
    let rebuilt = false

    for (const table of schemaObjects(ref, 'table')) {
      const dbTableSql = existingTableSql.get(table.name)

      if (dbTableSql === undefined) {
        db.exec(table.sql)
        continue
      }

      const normalizedDbSql = normalizeTableSql(dbTableSql)
      const normalizedRefSql = normalizeTableSql(table.sql)

      if (normalizedDbSql === normalizedRefSql) {
        continue
      }

      const refColumns = tableColumns(ref, table.name)
      const dbColumns = tableColumns(db, table.name)
      const dbNames = new Set(dbColumns.map((column) => column.name))
      const refNames = new Set(refColumns.map((column) => column.name))
      const pkChanged = !sameList(primaryKeyOf(dbColumns), primaryKeyOf(refColumns))
      const migration = tableMigrations[table.name]

      if (pkChanged && !migration?.allowPrimaryKeyChange) {
        throw new Error(`Cannot automatically migrate primary key change on table "${table.name}"`)
      }

      assertMigratableColumns(table.name, refColumns, dbNames, migration)

      const missingColumns = refColumns.filter((column) => !dbNames.has(column.name))
      const droppedColumns = dbColumns.filter((column) => !refNames.has(column.name))
      const hasCustomMissingExpr = missingColumns.some(
        (column) => migration?.columnExpr?.(column, dbNames) !== undefined,
      )

      if (
        !pkChanged &&
        droppedColumns.length === 0 &&
        missingColumns.length > 0 &&
        !hasCustomMissingExpr &&
        canAlterAddColumns(normalizedDbSql, missingColumns, normalizedRefSql)
      ) {
        for (const column of missingColumns) {
          db.exec(alterAddColumnSql(table.name, column))
        }

        continue
      }

      rebuildTable(db, table.name, table.sql, dbNames, refColumns, migration)
      rebuilt = true
    }

    syncSchemaObjects(db, ref, 'index')
    syncSchemaObjects(db, ref, 'trigger')

    return rebuilt
  } finally {
    ref.close()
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

const connect = (file: string) => {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })

  const db = new CachedDatabase(file)

  // WAL + synchronous=normal is crash-safe and avoids main-thread fsync stalls on every commit.
  db.exec('pragma journal_mode = wal')
  db.exec('pragma synchronous = normal')
  db.exec('pragma foreign_keys = on')
  db.exec('pragma busy_timeout = 5000')
  db.exec('pragma cache_size = -16000')
  db.exec('pragma temp_store = memory')
  // Set before the first table, which is the only time SQLite accepts the mode without a rewrite.
  db.exec('pragma auto_vacuum = incremental')

  if (schemaVersionOf(db) !== schemaFingerprint) {
    try {
      const rebuilt = syncSchema(db)

      seedDefaultContainer(db)
      db.exec(`pragma user_version = ${schemaFingerprint}`)

      if (rebuilt) {
        db.exec('pragma incremental_vacuum')
        db.exec('pragma wal_checkpoint(truncate)')
      }
    } catch (error) {
      db.close()
      throw error
    }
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
