import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-db-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase, transaction } = await import('./chat-db.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

it('creates the schema on a fresh database', () => {
  const db = chatDatabase()
  const tables = db
    .prepare("select name from sqlite_master where type = 'table' order by name")
    .all() as { name: string }[]

  expect(tables.map((row) => row.name)).toEqual(
    expect.arrayContaining(['sessions', 'messages', 'containers', 'checkpoints', 'snapshot_blobs']),
  )
})

const containerCount = () =>
  (chatDatabase().prepare('select count(*) as n from containers').get() as { n: number }).n

const insertContainer = (id: string) => {
  chatDatabase()
    .prepare(
      "insert into containers (id, kind, name, roots, created_at, updated_at) values (?, 'group', ?, '[]', 't', 't')",
    )
    .run(id, id)
}

it('nested transaction rolls back only the inner work', () => {
  const before = containerCount()

  transaction(() => {
    insertContainer('tx-outer')

    expect(() =>
      transaction(() => {
        insertContainer('tx-inner')
        throw new Error('inner boom')
      }),
    ).toThrow('inner boom')
  })

  expect(containerCount()).toBe(before + 1)
  expect(
    chatDatabase().prepare('select id from containers where id = ?').get('tx-inner'),
  ).toBeUndefined()
})

it('outer rollback also drops committed inner work', () => {
  const before = containerCount()

  expect(() =>
    transaction(() => {
      transaction(() => insertContainer('tx-inner-2'))
      throw new Error('outer boom')
    }),
  ).toThrow('outer boom')

  expect(containerCount()).toBe(before)
})

it('rejects a callback that returns a promise instead of running async work inside the transaction', () => {
  const before = containerCount()

  expect(() =>
    transaction((() => Promise.resolve(insertContainer('tx-async'))) as unknown as () => void),
  ).toThrow('callbacks must be synchronous')
  expect(containerCount()).toBe(before)
})

it('refuses to open a transaction on a connection someone else already opened one on', () => {
  const db = chatDatabase()

  db.exec('begin')

  try {
    expect(() => transaction(() => insertContainer('tx-outsider'))).toThrow(
      'already in a transaction',
    )
  } finally {
    db.exec('rollback')
  }
})

it('migrates legacy checkpoint_files without double-counting snapshot blob refs', () => {
  const legacyHome = mkdtempSync(join(tmpdir(), 'pilot-chat-db-legacy-'))
  const legacyFile = join(legacyHome, 'sessions.db')
  const raw = new DatabaseSync(legacyFile)

  try {
    raw.exec(`
      pragma foreign_keys = on;
      create table sessions (
        id text primary key,
        title text not null,
        title_auto integer not null default 0,
        created_at text not null,
        updated_at text not null,
        archived_at text,
        run_status text,
        unread integer not null default 0,
        provider_id text not null,
        model_id text not null,
        effort text not null default 'off',
        container_id text,
        agent_id text,
        todos text,
        system_prompt text,
        prompt_stamp text,
        tool_names text,
        agent_tools text,
        context_summary text,
        context_compacted_seq integer,
        context_compacted_at text,
        context_estimated_tokens integer,
        prune_before_seq integer
      ) strict;
      create table checkpoints (
        id text primary key,
        session_id text not null references sessions (id) on delete cascade,
        seq integer not null,
        created_at text not null
      ) strict;
      create table checkpoint_files (
        checkpoint_id text not null references checkpoints (id) on delete cascade,
        path text not null,
        before_hash text,
        after_hash text,
        primary key (checkpoint_id, path)
      ) strict;
      create table snapshot_blobs (
        hash text primary key,
        size integer not null,
        refs integer not null default 0,
        created_at text not null
      ) strict;
      create trigger snapshot_blob_kept after insert on checkpoint_files
      when new.before_hash is not null
      begin
        update snapshot_blobs set refs = refs + 1 where hash = new.before_hash;
      end;
      create trigger snapshot_blob_released after delete on checkpoint_files
      when old.before_hash is not null
      begin
        update snapshot_blobs set refs = refs - 1 where hash = old.before_hash;
      end;
    `)
    raw
      .prepare(
        "insert into sessions (id, title, created_at, updated_at, provider_id, model_id) values ('s1', 't', 't', 't', 'p', 'm')",
      )
      .run()
    raw
      .prepare(
        "insert into checkpoints (id, session_id, seq, created_at) values ('c1', 's1', 1, 't')",
      )
      .run()
    raw
      .prepare(
        "insert into snapshot_blobs (hash, size, refs, created_at) values ('h1', 10, 0, 't')",
      )
      .run()
    raw
      .prepare(
        "insert into checkpoint_files (checkpoint_id, path, before_hash, after_hash) values ('c1', '/a.ts', 'h1', 'h2')",
      )
      .run()
    expect(
      (raw.prepare("select refs from snapshot_blobs where hash = 'h1'").get() as { refs: number })
        .refs,
    ).toBe(1)
    raw.close()

    closeChatDatabase()
    setDataDirForTest(legacyHome)

    const db = chatDatabase()
    const columns = db.prepare('pragma table_info(checkpoint_files)').all() as {
      name: string
      pk: number
    }[]

    expect(columns.map((column) => column.name)).toEqual([
      'checkpoint_id',
      'connection_id',
      'path',
      'mode',
      'before_hash',
      'after_hash',
    ])
    expect(
      columns
        .filter((column) => column.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => column.name),
    ).toEqual(['checkpoint_id', 'connection_id', 'path'])

    expect(db.prepare('select * from checkpoint_files').all()).toEqual([
      {
        checkpoint_id: 'c1',
        connection_id: 'local',
        path: '/a.ts',
        mode: null,
        before_hash: 'h1',
        after_hash: 'h2',
      },
    ])
    expect(
      (db.prepare("select refs from snapshot_blobs where hash = 'h1'").get() as { refs: number })
        .refs,
    ).toBe(1)

    db.prepare(
      "insert into checkpoint_files (checkpoint_id, connection_id, path, mode, before_hash, after_hash) values ('c1', 'wsl-ubuntu', '/a.ts', ?, 'h1', 'h3')",
    ).run(0o644)
    expect(
      (db.prepare("select refs from snapshot_blobs where hash = 'h1'").get() as { refs: number })
        .refs,
    ).toBe(2)

    db.prepare("delete from checkpoints where id = 'c1'").run()
    expect(
      (db.prepare("select refs from snapshot_blobs where hash = 'h1'").get() as { refs: number })
        .refs,
    ).toBe(0)
  } finally {
    if (raw.isOpen) {
      raw.close()
    }

    closeChatDatabase()
    setDataDirForTest(home)
    rmSync(legacyHome, { recursive: true, force: true })
  }
})

it('adds queued_prompts.agent_refs when a version 2 database is opened', () => {
  const oldHome = mkdtempSync(join(tmpdir(), 'pilot-chat-db-v2-'))
  const raw = new DatabaseSync(join(oldHome, 'sessions.db'))

  try {
    raw.exec(`
      create table queued_prompts (
        session_id   text    not null,
        id           text    not null,
        position     integer not null,
        text         text    not null,
        display      text,
        session_refs text,
        mode         text    not null default 'followUp',
        primary key (session_id, id)
      ) strict;
      pragma user_version = 2;
    `)
    raw.close()

    closeChatDatabase()
    setDataDirForTest(oldHome)

    const columns = chatDatabase().prepare('pragma table_info(queued_prompts)').all() as {
      name: string
    }[]

    expect(columns.map((column) => column.name)).toContain('agent_refs')
    expect(columns.map((column) => column.name)).toContain('internal')
  } finally {
    if (raw.isOpen) {
      raw.close()
    }

    closeChatDatabase()
    setDataDirForTest(home)
    rmSync(oldHome, { recursive: true, force: true })
  }
})
