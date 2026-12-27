import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-subagent-activity-'))
setDataDirForTest(home)

const { closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const {
  finishRun,
  listChatUsageRows,
  listChildToolCallMessages,
  listDescendantUsageRows,
  listMessageRuns,
  startSession,
} = await import('./chat-store.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

it('reads assistant runs with persisted timing and links child sessions to their spawning reply', () => {
  const owner = 'test-instance'
  const parentId = randomUUID()
  const parentRun = randomUUID()
  const parentReply = randomUUID()
  const childId = randomUUID()
  const childRun = randomUUID()
  const childReply = randomUUID()

  startSession({
    id: parentId,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'delegate this',
    runId: parentRun,
    owner,
    replyId: parentReply,
  })

  expect(listMessageRuns(parentId)).toMatchObject([
    { id: parentReply, finished: false, content: '' },
  ])

  finishRun({
    runId: parentRun,
    owner,
    outcome: 'done',
    durationMs: 4200,
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      totals: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
    },
    parts: [
      {
        id: 'call-1',
        type: 'tool',
        name: 'delegate',
        input: '{}',
        output: 'done',
        childSessionId: childId,
      },
      { id: 'text-1', type: 'text', text: 'answer' },
    ],
  })

  startSession({
    id: childId,
    containerId: defaultChatContainerId,
    parentSessionId: parentId,
    parentToolCallId: 'call-1',
    agentId: 'explore',
    subagentName: 'Explore',
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'inspect',
    title: '[Explore] inspect',
    runId: childRun,
    owner,
    replyId: childReply,
  })

  finishRun({
    runId: childRun,
    owner,
    outcome: 'done',
    durationMs: 900,
    usage: {
      input: 20,
      output: 8,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 28,
      totals: { input: 20, output: 8, cacheRead: 0, cacheWrite: 0 },
    },
    parts: [{ id: 'text-2', type: 'text', text: 'child answer' }],
  })

  expect(listMessageRuns(parentId)).toMatchObject([
    { id: parentReply, finished: true, durationMs: 4200, content: 'answer' },
  ])
  expect(listMessageRuns(childId)).toMatchObject([
    { id: childReply, finished: true, durationMs: 900, content: 'child answer' },
  ])
  expect(listChildToolCallMessages(parentId)).toEqual(new Map([[childId, parentReply]]))

  const usage = listChatUsageRows()
  expect(usage.find((row) => row.id === parentId)).toMatchObject({
    values: { input: 10, output: 5 },
  })
  expect(usage.find((row) => row.id === parentId)?.parentSessionId).toBeUndefined()
  expect(usage.find((row) => row.id === childId)).toMatchObject({
    parentSessionId: parentId,
    values: { input: 20, output: 8 },
  })
  expect(listDescendantUsageRows(parentId)).toMatchObject([
    { id: childId, parentSessionId: parentId, values: { input: 20, output: 8 } },
  ])
  expect(listDescendantUsageRows(childId)).toEqual([])
})
