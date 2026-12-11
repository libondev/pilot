import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
