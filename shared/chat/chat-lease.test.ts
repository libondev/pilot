import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-lease-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const { readChatSession, startSession } = await import('./chat-store.js')
const {
  assertSessionIdle,
  heartbeatInstance,
  recoverInterruptedRuns,
  registerInstance,
  unregisterInstance,
} = await import('./chat-lease.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const startWith = (owner: string) => {
  const id = randomUUID()
  const runId = randomUUID()
  const replyId = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Fix the login redirect',
    runId,
    owner,
    replyId,
  })

  return { id, runId, replyId }
}

const leaseRow = (runId: string) =>
  chatDatabase().prepare('select owner, ended_at from runs where id = ?').get(runId) as
    | { owner: string; ended_at: string | null }
    | undefined

const replyRow = (messageId: string) =>
  chatDatabase()
    .prepare('select finished, interrupted from messages where id = ?')
    .get(messageId) as { finished: number; interrupted: number } | undefined

it('revives a stale instance with a fresh heartbeat before recovery settles its lease', () => {
  const live = randomUUID()
  registerInstance(live, process.pid)

  try {
    const { id, runId, replyId } = startWith(live)
    const stale = new Date(Date.now() - 10 * 60 * 1000).toISOString()

    chatDatabase().prepare('update instances set heartbeat_at = ? where id = ?').run(stale, live)
    heartbeatInstance(live)

    expect(recoverInterruptedRuns()).not.toContain(id)
    expect(leaseRow(runId)).toEqual({ owner: live, ended_at: null })
    expect(replyRow(replyId)).toEqual({ finished: 0, interrupted: 0 })
  } finally {
    unregisterInstance(live)
  }
})

it('settles an unregistered instance’s lease on the next idle check', () => {
  const live = randomUUID()
  registerInstance(live, process.pid)
  const { id, runId, replyId } = startWith(live)

  unregisterInstance(live)

  expect(() => assertSessionIdle(id)).not.toThrow()
  expect(replyRow(replyId)).toEqual({ finished: 1, interrupted: 1 })
  expect(leaseRow(runId)).toBeUndefined()
  expect(
    chatDatabase().prepare('select run_status from sessions where id = ?').get(id) as {
      run_status: string
    },
  ).toEqual({ run_status: 'interrupted' })
  expect(readChatSession(id)?.messages.at(-1)?.interrupted).toBe(true)
})
