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
  appendSquadNote,
  deleteSquadNote,
  dispatchSeqOfThread,
  listLatestSquadBoard,
  listSquadBoard,
  listSquadNotes,
  postSquadBoard,
  readSquadNote,
  renameSquadNote,
  writeSquadNote,
} from './squad-store.js'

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

describe('squad-store', () => {
  beforeEach(() => {
    dataPath = mkdtempSync(join(tmpdir(), 'pilot-squad-store-'))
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

    const first = writeSquadNote(sessionId, {
      name: 'plan.md',
      content: 'Step 1',
      authorAgentId: 'leader',
      authorName: 'Leader',
    })
    expect(first.name).toBe('plan.md')
    expect(readSquadNote(sessionId, 'plan.md')?.content).toBe('Step 1')

    appendSquadNote(sessionId, {
      name: 'plan.md',
      content: 'Step 2',
      authorAgentId: 'worker',
      authorName: 'Worker',
    })
    expect(readSquadNote(sessionId, 'plan.md')?.content).toBe('Step 1\n\nStep 2')
    expect(listSquadNotes(sessionId)).toHaveLength(1)

    expect(deleteSquadNote(sessionId, 'plan.md')).toBe(true)
    expect(deleteSquadNote(sessionId, 'plan.md')).toBe(false)
    expect(listSquadNotes(sessionId)).toEqual([])
  })

  it('appends sequential board entries and filters with fromSeq', () => {
    const sessionId = createSession()

    const a = postSquadBoard(sessionId, {
      authorName: 'Leader',
      kind: 'dispatch',
      body: 'Explore auth module',
    })
    const b = postSquadBoard(sessionId, {
      authorAgentId: 'explore',
      authorName: 'Explore',
      kind: 'result',
      body: 'Found auth middleware',
    })

    expect(a.seq).toBe(1)
    expect(b.seq).toBe(2)
    expect(listSquadBoard(sessionId).map((entry) => entry.seq)).toEqual([1, 2])
    expect(listSquadBoard(sessionId, 2).map((entry) => entry.id)).toEqual([b.id])
  })

  it('persists and reads back mentions on board entries', () => {
    const sessionId = createSession()

    const entry = postSquadBoard(sessionId, {
      authorName: 'Explore',
      kind: 'update',
      body: 'Found schema; @worker please update store.',
      mentions: ['worker', 'leader'],
    })

    expect(entry.mentions).toEqual(['worker', 'leader'])
    expect(listSquadBoard(sessionId)[0]?.mentions).toEqual(['worker', 'leader'])
  })

  it('cascades note and board deletion when parent session is deleted', () => {
    const sessionId = createSession()

    writeSquadNote(sessionId, { name: 'notes.md', content: 'draft' })
    postSquadBoard(sessionId, { kind: 'note', body: 'hello' })

    deleteChatSession(sessionId, owner)
    expect(listSquadNotes(sessionId)).toEqual([])
    expect(listSquadBoard(sessionId)).toEqual([])
  })

  it('persists thread, target agent, and reply-to relations', () => {
    const sessionId = createSession()

    const dispatch = postSquadBoard(sessionId, {
      authorName: 'Leader',
      kind: 'dispatch',
      body: 'Assigned "task" to Explore: go',
      threadId: 'child-1',
      targetAgentId: 'explore',
    })
    expect(dispatch.threadId).toBe('child-1')
    expect(dispatch.targetAgentId).toBe('explore')
    expect(dispatchSeqOfThread(sessionId, 'child-1')).toBe(dispatch.seq)

    const result = postSquadBoard(sessionId, {
      authorName: 'Explore',
      kind: 'result',
      body: 'done',
      threadId: 'child-1',
      replyToSeq: dispatch.seq,
    })
    expect(result.threadId).toBe('child-1')
    expect(result.replyToSeq).toBe(dispatch.seq)
    expect(listSquadBoard(sessionId)[1]).toMatchObject({
      threadId: 'child-1',
      replyToSeq: dispatch.seq,
    })
    expect(dispatchSeqOfThread(sessionId, 'missing')).toBeNull()
  })

  it('reads the latest board entries in ascending order past 200 items and handles NaN fromSeq', () => {
    const sessionId = createSession()

    for (let index = 1; index <= 205; index += 1) {
      postSquadBoard(sessionId, { kind: 'update', body: `entry-${index}` })
    }

    expect(listLatestSquadBoard(sessionId, 6).map((entry) => entry.seq)).toEqual([
      200, 201, 202, 203, 204, 205,
    ])
    expect(listSquadBoard(sessionId, Number.NaN, 3).map((entry) => entry.seq)).toEqual([1, 2, 3])
  })

  it('renames a note and rejects a missing source or a taken destination', () => {
    const sessionId = createSession()
    const created = writeSquadNote(sessionId, { name: 'plan.md', content: 'v1' })
    writeSquadNote(sessionId, { name: 'other.md', content: 'x' })

    const renamed = renameSquadNote(sessionId, 'plan.md', 'api.md')
    expect(renamed.name).toBe('api.md')
    expect(renamed.updatedAt).toBe(created.updatedAt)
    expect(readSquadNote(sessionId, 'api.md')?.content).toBe('v1')
    expect(readSquadNote(sessionId, 'plan.md')).toBeNull()

    expect(() => renameSquadNote(sessionId, 'missing.md', 'x.md')).toThrow(/not found/)
    expect(() => renameSquadNote(sessionId, 'api.md', 'other.md')).toThrow(/already exists/)
  })

  it('enforces optimistic concurrency on write and skips empty append', () => {
    const sessionId = createSession()
    const created = writeSquadNote(sessionId, { name: 'plan.md', content: 'v1' })

    expect(appendSquadNote(sessionId, { name: 'plan.md', content: '' }).content).toBe('v1')

    expect(() =>
      writeSquadNote(sessionId, {
        name: 'plan.md',
        content: 'stale',
        expectedUpdatedAt: '1970-01-01T00:00:00.000Z',
      }),
    ).toThrow(/updated by another member/)

    const updated = writeSquadNote(sessionId, {
      name: 'plan.md',
      content: 'v2',
      expectedUpdatedAt: created.updatedAt,
    })
    expect(updated.content).toBe('v2')
  })
})
