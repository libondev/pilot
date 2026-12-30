import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'
import { closeChatDatabase } from './chat-db.js'
import { registerInstance, unregisterInstance } from './chat-lease.js'
import { deleteChatSession, startSession } from './chat-store.js'
import { defaultChatContainerId } from './chat.js'
import {
  appendSharedNote,
  createSharedTask,
  deleteSharedNote,
  deleteSharedTask,
  dispatchSeqOfThread,
  listLatestSharedBoard,
  listSharedBoard,
  listSharedNotes,
  listSharedTasks,
  postSharedBoard,
  readSharedNote,
  renameSharedNote,
  updateSharedTask,
  writeSharedNote,
} from './shared-store.js'

let dataPath = ''
const owner = `test-owner-${randomUUID()}`

const createSession = () => {
  const id = randomUUID()
  startSession({
    id,
    containerId: defaultChatContainerId,
    squadId: 'dev-team',
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'build feature',
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })
  return id
}

describe('shared-store', () => {
  beforeEach(() => {
    dataPath = mkdtempSync(join(tmpdir(), 'pilot-shared-store-'))
    setDataDirForTest(dataPath)
    registerInstance(owner, process.pid)
  })

  afterEach(() => {
    try {
      unregisterInstance(owner)
    } catch {
      // ignore if already removed
    }
    closeChatDatabase()
    setDataDirForTest(undefined)
    rmSync(dataPath, { recursive: true, force: true })
  })

  it('supports note create, overwrite, append, read, list, and delete', () => {
    const sessionId = createSession()

    const first = writeSharedNote(sessionId, {
      name: 'plan.md',
      content: 'Step 1',
      authorAgentId: 'leader',
      authorName: 'Leader',
    })
    expect(first.name).toBe('plan.md')
    expect(readSharedNote(sessionId, 'plan.md')?.content).toBe('Step 1')

    appendSharedNote(sessionId, {
      name: 'plan.md',
      content: 'Step 2',
      authorAgentId: 'worker',
      authorName: 'Worker',
    })
    expect(readSharedNote(sessionId, 'plan.md')?.content).toBe('Step 1\n\nStep 2')
    expect(listSharedNotes(sessionId)).toHaveLength(1)

    expect(deleteSharedNote(sessionId, 'plan.md')).toBe(true)
    expect(deleteSharedNote(sessionId, 'plan.md')).toBe(false)
    expect(listSharedNotes(sessionId)).toEqual([])
  })

  it('appends sequential board entries and filters with fromSeq', () => {
    const sessionId = createSession()

    const a = postSharedBoard(sessionId, {
      authorName: 'Leader',
      kind: 'dispatch',
      body: 'Explore auth module',
    })
    const b = postSharedBoard(sessionId, {
      authorAgentId: 'explore',
      authorName: 'Explore',
      kind: 'result',
      body: 'Found auth middleware',
    })

    expect(a.seq).toBe(1)
    expect(b.seq).toBe(2)
    expect(listSharedBoard(sessionId).map((entry) => entry.seq)).toEqual([1, 2])
    expect(listSharedBoard(sessionId, 2).map((entry) => entry.id)).toEqual([b.id])
  })

  it('persists and reads back mentions on board entries', () => {
    const sessionId = createSession()

    const entry = postSharedBoard(sessionId, {
      authorName: 'Explore',
      kind: 'update',
      body: 'Found schema; @worker please update store.',
      mentions: ['worker', 'leader'],
    })

    expect(entry.mentions).toEqual(['worker', 'leader'])
    expect(listSharedBoard(sessionId)[0]?.mentions).toEqual(['worker', 'leader'])
  })

  it('persists files and outcome on board entries and reads them back', () => {
    const sessionId = createSession()

    const entry = postSharedBoard(sessionId, {
      authorName: 'Explore',
      kind: 'result',
      body: 'done',
      files: ['src/a.ts', 'src/b.ts'],
      outcome: 'completed',
    })

    expect(entry.files).toEqual(['src/a.ts', 'src/b.ts'])
    expect(entry.outcome).toBe('completed')
    expect(listSharedBoard(sessionId)[0]).toMatchObject({
      files: ['src/a.ts', 'src/b.ts'],
      outcome: 'completed',
    })
    expect(listLatestSharedBoard(sessionId)[0]).toMatchObject({
      files: ['src/a.ts', 'src/b.ts'],
      outcome: 'completed',
    })
  })

  it('normalizes files and ignores an unknown outcome', () => {
    const sessionId = createSession()

    const entry = postSharedBoard(sessionId, {
      kind: 'result',
      body: 'done',
      files: ['  src/a.ts  ', '', 'src/a.ts', '   ', 'src/b.ts'],
      outcome: 'bogus' as never,
    })

    expect(entry.files).toEqual(['src/a.ts', 'src/b.ts'])
    expect(entry.outcome).toBeUndefined()
    expect(listSharedBoard(sessionId)[0]?.files).toEqual(['src/a.ts', 'src/b.ts'])
    expect(listSharedBoard(sessionId)[0]?.outcome).toBeUndefined()
  })

  it('stores no files when the normalized list is empty and keeps old entries fieldless', () => {
    const sessionId = createSession()

    const empty = postSharedBoard(sessionId, {
      kind: 'result',
      body: 'done',
      files: ['   ', ''],
    })
    const plain = postSharedBoard(sessionId, { kind: 'note', body: 'hello' })

    expect(empty.files).toBeUndefined()
    expect(plain.files).toBeUndefined()
    expect(plain.outcome).toBeUndefined()
    expect(listSharedBoard(sessionId).every((entry) => entry.files === undefined)).toBe(true)
  })

  it('cascades note and board deletion when parent session is deleted', () => {
    const sessionId = createSession()

    writeSharedNote(sessionId, { name: 'notes.md', content: 'draft' })
    postSharedBoard(sessionId, { kind: 'note', body: 'hello' })

    deleteChatSession(sessionId, owner)
    expect(listSharedNotes(sessionId)).toEqual([])
    expect(listSharedBoard(sessionId)).toEqual([])
  })

  it('persists thread, target agent, and reply-to relations', () => {
    const sessionId = createSession()

    const dispatch = postSharedBoard(sessionId, {
      authorName: 'Leader',
      kind: 'dispatch',
      body: 'Assigned "task" to Explore: go',
      threadId: 'child-1',
      targetAgentId: 'explore',
    })
    expect(dispatch.threadId).toBe('child-1')
    expect(dispatch.targetAgentId).toBe('explore')
    expect(dispatchSeqOfThread(sessionId, 'child-1')).toBe(dispatch.seq)

    const result = postSharedBoard(sessionId, {
      authorName: 'Explore',
      kind: 'result',
      body: 'done',
      threadId: 'child-1',
      replyToSeq: dispatch.seq,
    })
    expect(result.threadId).toBe('child-1')
    expect(result.replyToSeq).toBe(dispatch.seq)
    expect(listSharedBoard(sessionId)[1]).toMatchObject({
      threadId: 'child-1',
      replyToSeq: dispatch.seq,
    })
    expect(dispatchSeqOfThread(sessionId, 'missing')).toBeNull()
  })

  it('reads the latest board entries in ascending order past 200 items and handles NaN fromSeq', () => {
    const sessionId = createSession()

    for (let index = 1; index <= 205; index += 1) {
      postSharedBoard(sessionId, { kind: 'update', body: `entry-${index}` })
    }

    expect(listLatestSharedBoard(sessionId, 6).map((entry) => entry.seq)).toEqual([
      200, 201, 202, 203, 204, 205,
    ])
    expect(listSharedBoard(sessionId, Number.NaN, 3).map((entry) => entry.seq)).toEqual([1, 2, 3])
  })

  it('renames a note and rejects a missing source or a taken destination', () => {
    const sessionId = createSession()
    const created = writeSharedNote(sessionId, { name: 'plan.md', content: 'v1' })
    writeSharedNote(sessionId, { name: 'other.md', content: 'x' })

    const renamed = renameSharedNote(sessionId, 'plan.md', 'api.md')
    expect(renamed.name).toBe('api.md')
    expect(renamed.updatedAt).toBe(created.updatedAt)
    expect(readSharedNote(sessionId, 'api.md')?.content).toBe('v1')
    expect(readSharedNote(sessionId, 'plan.md')).toBeNull()

    expect(() => renameSharedNote(sessionId, 'missing.md', 'x.md')).toThrow(/not found/)
    expect(() => renameSharedNote(sessionId, 'api.md', 'other.md')).toThrow(/already exists/)
  })

  it('enforces optimistic concurrency on write and skips empty append', () => {
    const sessionId = createSession()
    const created = writeSharedNote(sessionId, { name: 'plan.md', content: 'v1' })

    expect(appendSharedNote(sessionId, { name: 'plan.md', content: '' }).content).toBe('v1')

    expect(() =>
      writeSharedNote(sessionId, {
        name: 'plan.md',
        content: 'stale',
        expectedUpdatedAt: '1970-01-01T00:00:00.000Z',
      }),
    ).toThrow(/updated by another member/)

    const updated = writeSharedNote(sessionId, {
      name: 'plan.md',
      content: 'v2',
      expectedUpdatedAt: created.updatedAt,
    })
    expect(updated.content).toBe('v2')
  })

  it('creates, updates, deletes shared tasks with file overlap checks and dependency tracking', () => {
    const sessionId = createSession()

    const first = createSharedTask(sessionId, {
      title: 'Update API schema',
      owner: '@worker#1',
      files: ['src\\api', 'src/api/index.ts'],
      status: 'in_progress',
    })
    expect(first.task).toMatchObject({
      id: 1,
      title: 'Update API schema',
      owner: 'worker#1',
      status: 'in_progress',
      files: ['src/api', 'src/api/index.ts'],
    })
    expect(first.conflicts).toEqual([])

    const second = createSharedTask(sessionId, {
      title: 'Add API handler',
      owner: 'worker#2',
      dependsOn: [first.task.id],
      files: ['./src/api/routes.ts'],
      status: 'in_progress',
    })
    expect(second.unfinishedDeps).toEqual([1])
    expect(second.conflicts).toHaveLength(1)
    expect(second.conflicts[0]).toMatchObject({
      taskId: 1,
      owner: 'worker#1',
      files: ['src/api/routes.ts'],
    })

    expect(() =>
      updateSharedTask(sessionId, first.task.id, { dependsOn: [second.task.id] }),
    ).toThrow(/cycle/)

    const doneFirst = updateSharedTask(sessionId, first.task.id, { status: 'done' })
    expect(doneFirst.newlyUnblocked.map((task) => task.id)).toEqual([second.task.id])
    expect(doneFirst.conflicts).toEqual([])

    const afterDelete = createSharedTask(sessionId, {
      title: 'Follow-up docs',
      dependsOn: [second.task.id],
    })
    expect(deleteSharedTask(sessionId, second.task.id)).toBe(true)
    expect(
      listSharedTasks(sessionId).find((task) => task.id === afterDelete.task.id)?.dependsOn,
    ).toBeUndefined()
  })
})
