import type { ChatContextCompaction } from './chat.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-compaction-store-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const { readChatSession, startSession } = await import('./chat-store.js')
const {
  clampPruneBefore,
  dropCompactionCovering,
  dropStaleCompaction,
  readSessionPruneBefore,
  updateSessionCompaction,
  updateSessionPruneBefore,
} = await import('./chat-compaction-store.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const startSessionRow = () => {
  const id = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Fix the login redirect',
    runId: randomUUID(),
    owner: 'test-instance',
    replyId: randomUUID(),
  })

  return id
}

const compactionAt = (seq: number, estimatedTokens = 50): ChatContextCompaction => ({
  segments: [
    {
      summary: `summary ${seq}`,
      coveredSeq: seq,
      createdAt: '2026-01-01T00:00:00.000Z',
      tools: [],
    },
  ],
  compactedSeq: seq,
  compactedAt: '2026-01-01T00:00:00.000Z',
  estimatedTokens,
})

it('moves the compaction point forward only and hides half-written columns', () => {
  const id = startSessionRow()

  expect(readChatSession(id)?.compaction).toBeUndefined()
  expect(updateSessionCompaction(id, compactionAt(2))).toBe(true)
  expect(readChatSession(id)?.compaction).toMatchObject({ compactedSeq: 2, estimatedTokens: 50 })

  expect(updateSessionCompaction(id, compactionAt(2))).toBe(false)
  expect(updateSessionCompaction(id, compactionAt(1))).toBe(false)
  expect(readChatSession(id)?.compaction?.compactedSeq).toBe(2)

  expect(updateSessionCompaction(id, compactionAt(4, 80))).toBe(true)
  expect(readChatSession(id)?.compaction).toMatchObject({ compactedSeq: 4, estimatedTokens: 80 })

  chatDatabase().prepare('update sessions set context_estimated_tokens = null where id = ?').run(id)
  expect(readChatSession(id)?.compaction).toBeUndefined()

  chatDatabase()
    .prepare(
      'update sessions set context_summary = ?, context_compacted_seq = 4, context_compacted_at = ?, context_estimated_tokens = 10 where id = ?',
    )
    .run('not-json', '2026-01-01T00:00:00.000Z', id)
  expect(readChatSession(id)?.compaction).toBeUndefined()
})

it('keeps the prune boundary forward only and clamps it to the remaining history', () => {
  const id = startSessionRow()

  expect(readSessionPruneBefore(id)).toBe(0)
  updateSessionPruneBefore(id, 5)
  expect(readSessionPruneBefore(id)).toBe(5)

  updateSessionPruneBefore(id, 3)
  expect(readSessionPruneBefore(id)).toBe(5)

  updateSessionPruneBefore(id, 8)
  expect(readSessionPruneBefore(id)).toBe(8)

  clampPruneBefore(chatDatabase(), id, 2)
  expect(readSessionPruneBefore(id)).toBe(2)

  clampPruneBefore(chatDatabase(), id, -4)
  expect(readSessionPruneBefore(id)).toBe(0)
})

it('drops a stale summary above the remaining messages and one covering a changed seq', () => {
  const id = startSessionRow()
  const db = chatDatabase()
  const maxSeq =
    (
      db
        .prepare('select coalesce(max(seq), 0) as seq from messages where session_id = ?')
        .get(id) as {
        seq: number
      }
    ).seq || 1

  expect(updateSessionCompaction(id, compactionAt(maxSeq + 5))).toBe(true)
  dropStaleCompaction(db, id)
  expect(readChatSession(id)?.compaction).toBeUndefined()

  expect(updateSessionCompaction(id, compactionAt(2))).toBe(true)
  dropCompactionCovering(db, id, 3)
  expect(readChatSession(id)?.compaction?.compactedSeq).toBe(2)

  dropCompactionCovering(db, id, 2)
  expect(readChatSession(id)?.compaction).toBeUndefined()
})
