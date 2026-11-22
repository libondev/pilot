import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-db-'))
process.env.PILOT_HOME = home

const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')

afterAll(() => {
  closeChatDatabase()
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
