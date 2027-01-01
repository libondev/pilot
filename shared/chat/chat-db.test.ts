import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-db-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase, schemaFingerprint, transaction } =
  await import('./chat-db.js')
const { readChatSessionView } = await import('./chat-store.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const withTempDb = (setup: (raw: DatabaseSync) => void, verify: () => void) => {
  const tempHome = mkdtempSync(join(tmpdir(), 'pilot-chat-db-sync-'))
  const raw = new DatabaseSync(join(tempHome, 'sessions.db'))

  try {
    setup(raw)
    raw.close()

    closeChatDatabase()
    setDataDirForTest(tempHome)
    verify()
  } finally {
    if (raw.isOpen) {
      raw.close()
    }

    closeChatDatabase()
    setDataDirForTest(home)
    rmSync(tempHome, { recursive: true, force: true })
  }
}

it('creates the full schema and stores the fingerprint on a fresh database', () => {
  const db = chatDatabase()
  const tables = db
    .prepare("select name from sqlite_master where type = 'table' order by name")
    .all() as { name: string }[]
  const indexes = db
    .prepare("select name from sqlite_master where type = 'index' and sql is not null")
    .all() as { name: string }[]
  const triggers = db.prepare("select name from sqlite_master where type = 'trigger'").all() as {
    name: string
  }[]
  const version = (db.prepare('pragma user_version').get() as { user_version: number }).user_version

  expect(tables.map((row) => row.name)).toEqual(
    expect.arrayContaining(['sessions', 'messages', 'containers', 'checkpoints', 'snapshot_blobs']),
  )
  expect(indexes.map((row) => row.name)).toEqual(
    expect.arrayContaining(['sessions_by_parent', 'sessions_root_by_updated']),
  )
  expect(triggers.map((row) => row.name)).toEqual(
    expect.arrayContaining([
      'messages_parts_len_after_insert',
      'messages_parts_len_after_update',
      'snapshot_blob_kept',
      'snapshot_blob_released',
    ]),
  )
  expect(version).toBe(schemaFingerprint)
  expect(schemaFingerprint).toBeGreaterThanOrEqual(1000)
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
  withTempDb(
    (raw) => {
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
    },
    () => {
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
    },
  )
})

it('syncs missing columns, indexes and triggers even when user_version is an old integer', () => {
  withTempDb(
    (raw) => {
      raw.exec(`
        create table sessions (
          id text primary key,
          title text not null,
          title_auto integer not null default 0,
          created_at text not null,
          updated_at text not null,
          provider_id text not null,
          model_id text not null
        ) strict;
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
        create table prompt_state (
          session_id text not null primary key,
          inputs     text not null,
          updates    text
        ) strict;
        create table shared_board (
          id                text    primary key,
          session_id        text    not null,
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
        create index messages_by_session on sessions (id);
        create trigger stale_trigger after insert on sessions begin select 1; end;
        pragma user_version = 11;
      `)
    },
    () => {
      const db = chatDatabase()
      const columnNames = (table: string) =>
        (db.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map(
          (column) => column.name,
        )
      const indexes = (
        db
          .prepare("select name from sqlite_master where type = 'index' and sql is not null")
          .all() as { name: string }[]
      ).map((row) => row.name)
      const triggers = (
        db.prepare("select name from sqlite_master where type = 'trigger'").all() as {
          name: string
        }[]
      ).map((row) => row.name)
      const version = (db.prepare('pragma user_version').get() as { user_version: number })
        .user_version

      expect(columnNames('sessions')).toEqual(
        expect.arrayContaining(['parent_session_id', 'side_usage_totals', 'squad_id']),
      )
      expect(columnNames('queued_prompts')).toEqual(
        expect.arrayContaining(['agent_refs', 'internal']),
      )
      expect(columnNames('prompt_state')).toContain('update_seq')
      expect(columnNames('shared_board')).toEqual(expect.arrayContaining(['files', 'outcome']))
      expect(indexes).toEqual(
        expect.arrayContaining(['sessions_by_parent', 'sessions_root_by_updated']),
      )
      expect(indexes).not.toContain('messages_by_session')
      expect(triggers).not.toContain('stale_trigger')
      expect(version).toBe(schemaFingerprint)
    },
  )
})

it('rebuilds legacy messages column order while keeping child foreign keys and triggers intact', () => {
  const sessionId = '11111111-1111-4111-8111-111111111111'
  const m1Parts = '[{"id":"p1","type":"text","text":"hello"}]'
  const m2Parts = '[{"id":"p2","type":"text","text":"world"}]'

  withTempDb(
    (raw) => {
      raw.exec(`
        pragma foreign_keys = on;
        create table sessions (
          id text primary key,
          title text not null,
          title_auto integer not null default 0,
          created_at text not null,
          updated_at text not null,
          provider_id text not null,
          model_id text not null
        ) strict;
        create table messages (
          id text primary key,
          session_id text not null references sessions (id) on delete cascade,
          seq integer not null,
          role text not null check (role in ('user', 'assistant')),
          provider_id text,
          model_id text,
          parts text,
          created_at text not null,
          error text,
          interrupted integer not null default 0,
          stopped integer not null default 0,
          input_tokens integer,
          output_tokens integer,
          cache_read_tokens integer,
          cache_write_tokens integer,
          total_tokens integer,
          context_breakdown text,
          usage_totals text,
          duration_ms integer,
          response_ms integer,
          ttft_ms integer,
          finished integer not null default 1,
          variant_index integer not null default 0,
          variant_count integer not null default 1,
          transcript text,
          display text,
          truncated integer not null default 0,
          parts_len integer,
          shown_len integer not null default 0,
          toc_preview text,
          image_count integer not null default 0,
          tool_call_count integer not null default 0,
          unique (session_id, seq)
        ) strict;
        create table message_images (
          message_id text not null references messages (id) on delete cascade,
          part_id text not null,
          mime_type text not null,
          bytes blob not null,
          primary key (message_id, part_id)
        ) strict;
        create table pauses (
          request_id text not null primary key,
          session_id text not null references sessions (id) on delete cascade,
          message_id text not null references messages (id) on delete cascade,
          kind text not null check (kind in ('question', 'approval')),
          call_id text,
          payload text not null,
          scope text,
          created_at text not null
        ) strict;
        create table reply_variants (
          session_id text not null references sessions (id) on delete cascade,
          prompt_id text not null references messages (id) on delete cascade,
          variant_index integer not null,
          variant_count integer not null,
          archived_at text not null,
          snapshot text not null,
          provider_id text,
          model_id text,
          used_at text,
          usage_totals text,
          primary key (session_id, prompt_id, variant_index)
        ) strict;
      `)
      raw
        .prepare(
          "insert into sessions (id, title, created_at, updated_at, provider_id, model_id) values (?, 't', 't', 't', 'p', 'm')",
        )
        .run(sessionId)
      raw
        .prepare(
          `insert into messages (id, session_id, seq, role, parts, created_at, transcript, parts_len, shown_len, toc_preview, image_count, tool_call_count)
           values ('m1', ?, 1, 'user', ?, 't', 'tr', ?, 5, 'hello', 1, 2)`,
        )
        .run(sessionId, m1Parts, m1Parts.length)
      raw
        .prepare(
          `insert into messages (id, session_id, seq, role, parts, created_at, transcript, parts_len, shown_len, toc_preview, image_count, tool_call_count)
           values ('m2', ?, 2, 'assistant', ?, 't', 'tr2', null, 5, null, 0, 0)`,
        )
        .run(sessionId, m2Parts)
      raw
        .prepare(
          "insert into message_images (message_id, part_id, mime_type, bytes) values ('m1', 'p1', 'image/png', ?)",
        )
        .run(new Uint8Array([1, 2, 3]))
      raw
        .prepare(
          "insert into pauses (request_id, session_id, message_id, kind, payload, created_at) values ('r1', ?, 'm1', 'question', '{}', 't')",
        )
        .run(sessionId)
      raw
        .prepare(
          "insert into reply_variants (session_id, prompt_id, variant_index, variant_count, archived_at, snapshot) values (?, 'm1', 0, 1, 't', '{}')",
        )
        .run(sessionId)
    },
    () => {
      const db = chatDatabase()
      const columns = (db.prepare('pragma table_info(messages)').all() as { name: string }[]).map(
        (column) => column.name,
      )

      expect(columns.slice(-2)).toEqual(['parts', 'transcript'])
      expect(columns.indexOf('parts_len')).toBeLessThan(columns.indexOf('parts'))
      expect(columns.indexOf('shown_len')).toBeLessThan(columns.indexOf('parts'))
      expect(
        (db.prepare('pragma foreign_keys').get() as { foreign_keys: number }).foreign_keys,
      ).toBe(1)
      expect(
        db
          .prepare(
            'select id, parts, transcript, parts_len, shown_len, toc_preview, image_count, tool_call_count from messages order by seq',
          )
          .all(),
      ).toEqual([
        {
          id: 'm1',
          parts: m1Parts,
          transcript: 'tr',
          parts_len: m1Parts.length,
          shown_len: 5,
          toc_preview: 'hello',
          image_count: 1,
          tool_call_count: 2,
        },
        {
          id: 'm2',
          parts: m2Parts,
          transcript: 'tr2',
          parts_len: m2Parts.length,
          shown_len: 5,
          toc_preview: null,
          image_count: 0,
          tool_call_count: 0,
        },
      ])
      expect(m2Parts.length).toBeGreaterThan(4)

      expect(db.prepare('select message_id, part_id from message_images').all()).toEqual([
        { message_id: 'm1', part_id: 'p1' },
      ])
      expect(db.prepare('select request_id, message_id from pauses').all()).toEqual([
        { request_id: 'r1', message_id: 'm1' },
      ])
      expect(
        db.prepare('select session_id, prompt_id, snapshot from reply_variants').all(),
      ).toEqual([{ session_id: sessionId, prompt_id: 'm1', snapshot: '{}' }])

      const view = readChatSessionView(sessionId)

      expect(view?.session.messages.map((message) => message.id)).toEqual(['m1', 'm2'])
      expect(view?.history.entries.map((entry) => entry.id)).toEqual(['m1', 'm2'])

      const triggers = (
        db.prepare("select name from sqlite_master where type = 'trigger'").all() as {
          name: string
        }[]
      ).map((row) => row.name)

      expect(triggers).toEqual(
        expect.arrayContaining([
          'messages_parts_len_after_insert',
          'messages_parts_len_after_update',
        ]),
      )

      db.prepare("update messages set parts = 'hello world' where id = 'm1'").run()
      expect(
        (
          db.prepare("select parts_len from messages where id = 'm1'").get() as {
            parts_len: number
          }
        ).parts_len,
      ).toBe(11)
    },
  )
})

it('rebuilds legacy messages without parts_len from parts length', () => {
  const sessionId = '22222222-2222-4222-8222-222222222222'
  const parts = '[{"id":"p1","type":"text","text":"hello"}]'

  withTempDb(
    (raw) => {
      raw.exec(`
        create table sessions (
          id text primary key,
          title text not null,
          title_auto integer not null default 0,
          created_at text not null,
          updated_at text not null,
          provider_id text not null,
          model_id text not null
        ) strict;
        create table messages (
          id text primary key,
          session_id text not null references sessions (id) on delete cascade,
          seq integer not null,
          role text not null check (role in ('user', 'assistant')),
          parts text,
          created_at text not null
        ) strict;
      `)
      raw
        .prepare(
          "insert into sessions (id, title, created_at, updated_at, provider_id, model_id) values (?, 't', 't', 't', 'p', 'm')",
        )
        .run(sessionId)
      raw
        .prepare(
          "insert into messages (id, session_id, seq, role, parts, created_at) values ('m1', ?, 1, 'user', ?, 't')",
        )
        .run(sessionId, parts)
    },
    () => {
      const db = chatDatabase()
      const row = db.prepare("select parts_len from messages where id = 'm1'").get() as {
        parts_len: number
      }

      expect(row.parts_len).toBe(parts.length)

      const view = readChatSessionView(sessionId)

      expect(view?.session.messages.map((message) => message.id)).toEqual(['m1'])
    },
  )
})

it('throws on incompatible primary key changes', () => {
  withTempDb(
    (raw) => {
      raw.exec(`
        create table containers (
          id text not null,
          kind text not null,
          name text not null,
          roots text not null,
          file text,
          created_at text not null,
          updated_at text not null,
          primary key (id, kind)
        ) strict;
      `)
    },
    () => {
      expect(() => chatDatabase()).toThrow('primary key change on table "containers"')
    },
  )
})

it('throws when a missing column is NOT NULL without a default value', () => {
  withTempDb(
    (raw) => {
      raw.exec(`
        create table containers (
          id text not null primary key,
          kind text not null,
          name text not null,
          roots text not null,
          file text,
          created_at text not null
        ) strict;
      `)
    },
    () => {
      expect(() => chatDatabase()).toThrow(
        'NOT NULL column "containers.updated_at" without a default value',
      )
    },
  )
})

it('rebuilds any table when a CHECK constraint changes while preserving existing rows', () => {
  withTempDb(
    (raw) => {
      raw.exec(`
        create table containers (
          id         text not null primary key,
          kind       text not null check (kind in ('default', 'folder')),
          name       text not null,
          roots      text not null,
          file       text,
          created_at text not null,
          updated_at text not null
        ) strict;
      `)
      raw
        .prepare(
          "insert into containers (id, kind, name, roots, file, created_at, updated_at) values ('c1', 'folder', 'Docs', '[]', null, 't1', 't2')",
        )
        .run()
    },
    () => {
      const db = chatDatabase()

      expect(db.prepare("select id, kind, name from containers where id = 'c1'").get()).toEqual({
        id: 'c1',
        kind: 'folder',
        name: 'Docs',
      })

      db.prepare(
        "insert into containers (id, kind, name, roots, file, created_at, updated_at) values ('c2', 'workspace', 'Repo', '[]', null, 't1', 't2')",
      ).run()
      db.prepare(
        "insert into containers (id, kind, name, roots, file, created_at, updated_at) values ('c3', 'group', 'Team', '[]', null, 't1', 't2')",
      ).run()

      expect(
        db
          .prepare("select id, kind from containers where id in ('c1', 'c2', 'c3') order by id")
          .all(),
      ).toEqual([
        { id: 'c1', kind: 'folder' },
        { id: 'c2', kind: 'workspace' },
        { id: 'c3', kind: 'group' },
      ])
    },
  )
})

it('rebuilds any table when obsolete columns are dropped or column order changes', () => {
  const sessionId = '33333333-3333-4333-8333-333333333333'

  withTempDb(
    (raw) => {
      raw.exec(`
        pragma foreign_keys = on;
        create table sessions (
          id text primary key,
          title text not null,
          title_auto integer not null default 0,
          created_at text not null,
          updated_at text not null,
          provider_id text not null,
          model_id text not null
        ) strict;
        create table shared_notes (
          session_id      text not null references sessions (id) on delete cascade,
          name            text not null,
          updated_at      text not null,
          content         text not null,
          obsolete_col    text,
          author_agent_id text,
          author_name     text not null default '',
          primary key (session_id, name)
        ) strict;
      `)
      raw
        .prepare(
          "insert into sessions (id, title, created_at, updated_at, provider_id, model_id) values (?, 't', 't', 't', 'p', 'm')",
        )
        .run(sessionId)
      raw
        .prepare(
          "insert into shared_notes (session_id, name, updated_at, content, obsolete_col, author_agent_id, author_name) values (?, 'plan', 't2', 'body', 'drop me', 'worker', 'Worker')",
        )
        .run(sessionId)
    },
    () => {
      const db = chatDatabase()
      const columns = (
        db.prepare('pragma table_info(shared_notes)').all() as { name: string }[]
      ).map((column) => column.name)

      expect(columns).toEqual([
        'session_id',
        'name',
        'content',
        'author_agent_id',
        'author_name',
        'updated_at',
      ])
      expect(db.prepare('select * from shared_notes').all()).toEqual([
        {
          session_id: sessionId,
          name: 'plan',
          content: 'body',
          author_agent_id: 'worker',
          author_name: 'Worker',
          updated_at: 't2',
        },
      ])

      db.prepare('delete from sessions where id = ?').run(sessionId)
      expect(db.prepare('select * from shared_notes').all()).toEqual([])
    },
  )
})

it('uses ALTER TABLE for tail additions and stays idempotent with quoted rebuilt DDL', () => {
  const sessionId = '44444444-4444-4444-8444-444444444444'

  withTempDb(
    (raw) => {
      raw.exec(`
        create table sessions (
          id text primary key,
          title text not null,
          title_auto integer not null default 0,
          created_at text not null,
          updated_at text not null,
          provider_id text not null,
          model_id text not null
        ) strict;
        create table "prompt_state" (
          session_id text not null primary key references sessions (id) on delete cascade,
          inputs     text not null,
          updates    text
        ) strict;
        create table "containers" (
          id         text not null primary key,
          kind       text not null check (kind in ('default', 'folder', 'workspace', 'group')),
          name       text not null,
          roots      text not null,
          file       text,
          created_at text not null,
          updated_at text not null
        ) strict;
      `)
      raw
        .prepare(
          "insert into sessions (id, title, created_at, updated_at, provider_id, model_id) values (?, 't', 't', 't', 'p', 'm')",
        )
        .run(sessionId)
      raw
        .prepare(
          "insert into containers (id, kind, name, roots, file, created_at, updated_at) values ('c1', 'group', 'Team', '[]', null, 't1', 't2')",
        )
        .run()
      raw
        .prepare("insert into prompt_state (session_id, inputs, updates) values (?, '{}', 'u')")
        .run(sessionId)
      raw.exec('pragma user_version = 999')
    },
    () => {
      const db = chatDatabase()

      expect(db.prepare("select id, kind, name from containers where id = 'c1'").get()).toEqual({
        id: 'c1',
        kind: 'group',
        name: 'Team',
      })
      expect(
        db.prepare('select session_id, inputs, updates, update_seq from prompt_state').get(),
      ).toEqual({
        session_id: sessionId,
        inputs: '{}',
        updates: 'u',
        update_seq: null,
      })
      expect(
        (
          db
            .prepare("select sql from sqlite_master where type = 'table' and name = 'prompt_state'")
            .get() as { sql: string }
        ).sql,
      ).toContain('"update_seq"')

      // Re-syncing after resetting user_version should treat quoted DDL as already matching.
      db.exec('pragma user_version = 998')
      closeChatDatabase()
      const reopened = chatDatabase()

      expect(reopened.prepare('select session_id, updates from prompt_state').get()).toEqual({
        session_id: sessionId,
        updates: 'u',
      })
      expect(
        (reopened.prepare('pragma user_version').get() as { user_version: number }).user_version,
      ).toBe(schemaFingerprint)
    },
  )
})
