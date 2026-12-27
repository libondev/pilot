import type { ChatPart } from './chat.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-tool-intents-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const { startSession } = await import('./chat-store.js')
const { assertSessionIdle } = await import('./chat-lease.js')
const { recordToolIntents } = await import('./tool-intents.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const startReply = () => {
  const id = randomUUID()
  const runId = randomUUID()
  const replyId = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'openai', modelId: 'gpt-5' },
    effort: 'off',
    prompt: 'Fix the flaky test',
    runId,
    owner: randomUUID(),
    replyId,
  })

  return { id, runId, replyId }
}

const replyRow = (messageId: string) =>
  chatDatabase()
    .prepare('select transcript, parts, interrupted, finished from messages where id = ?')
    .get(messageId) as {
    transcript: string | null
    parts: string | null
    interrupted: number
    finished: number
  }

const intentsLeft = (runId: string) =>
  chatDatabase()
    .prepare('select count(*) as count from tool_intents where run_id = ?')
    .get(runId) as {
    count: number
  }

const usage = {
  input: 10,
  output: 4,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 14,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

it('answers the calls a crash left open, using the recorded replay policy', () => {
  const { id, runId, replyId } = startReply()
  const transcript = [
    { role: 'user', content: 'Fix the flaky test', timestamp: 1 },
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'call-read', name: 'read', arguments: {} },
        { type: 'toolCall', id: 'call-edit', name: 'edit', arguments: {} },
        { type: 'toolCall', id: 'call-grep', name: 'grep', arguments: {} },
      ],
      api: 'openai-completions',
      provider: 'openai',
      model: 'gpt-5',
      usage,
      stopReason: 'toolUse',
      timestamp: 2,
    },
  ]
  const parts: ChatPart[] = [
    { id: 'p0', type: 'text', text: 'Trying' },
    { id: 'call-read', type: 'tool', name: 'read', input: '{}' },
    { id: 'call-edit', type: 'tool', name: 'edit', input: '{}' },
    { id: 'call-grep', type: 'tool', name: 'grep', input: '{}' },
  ]

  chatDatabase()
    .prepare('update messages set transcript = ?, parts = ? where id = ?')
    .run(JSON.stringify(transcript), JSON.stringify(parts), replyId)
  recordToolIntents([
    { runId, messageId: replyId, callId: 'call-read', toolName: 'read', replay: 'safe' },
    { runId, messageId: replyId, callId: 'call-edit', toolName: 'edit', replay: 'unsafe' },
  ])

  assertSessionIdle(id)

  const row = replyRow(replyId)

  expect(row).toMatchObject({ interrupted: 1, finished: 1 })
  expect(intentsLeft(runId).count).toBe(0)

  const stored = JSON.parse(row.transcript ?? '[]') as {
    role: string
    toolCallId?: string
    toolName?: string
    isError?: boolean
    content: { type: string; text?: string }[]
  }[]
  const results = stored.slice(2)

  expect(results.map((entry) => [entry.role, entry.toolCallId])).toEqual([
    ['toolResult', 'call-read'],
    ['toolResult', 'call-edit'],
    ['toolResult', 'call-grep'],
  ])
  expect(results.every((entry) => entry.isError === true)).toBe(true)
  expect(results[0]?.content[0]?.text).toContain('It only reads, so running it again is safe.')
  expect(results[1]?.content[0]?.text).toContain('Its outcome is unknown')
  expect(results[2]?.content[0]?.text).toContain('it did not run')

  const storedParts = JSON.parse(row.parts ?? '[]') as ChatPart[]

  expect(storedParts[0]).toEqual({ id: 'p0', type: 'text', text: 'Trying' })
  expect(storedParts[1]).toMatchObject({
    id: 'call-read',
    type: 'tool',
    isError: true,
    output: expect.stringContaining('It only reads, so running it again is safe.'),
  })
  expect(storedParts[2]).toMatchObject({
    id: 'call-edit',
    type: 'tool',
    isError: true,
    output: expect.stringContaining('Its outcome is unknown'),
  })
  expect(storedParts[3]).toMatchObject({
    id: 'call-grep',
    type: 'tool',
    isError: true,
    output: expect.stringContaining('it did not run'),
  })
})

it('closes cards whose transcript never landed and cancels running nested calls', () => {
  const { id, replyId } = startReply()
  const parts: ChatPart[] = [
    {
      id: 'call-codemode',
      type: 'tool',
      name: 'codemode',
      input: '{}',
      calls: [{ id: 'call-codemode/1', name: 'read', args: '{}', status: 'running' }],
    },
    { id: 'call-done', type: 'tool', name: 'read', input: '{}', output: 'already done' },
  ]

  chatDatabase()
    .prepare('update messages set parts = ? where id = ?')
    .run(JSON.stringify(parts), replyId)

  assertSessionIdle(id)

  const stored = JSON.parse(replyRow(replyId).parts ?? '[]') as ChatPart[]
  const codemode = stored[0]

  expect(codemode).toMatchObject({
    type: 'tool',
    isError: true,
    output: expect.stringContaining('before this tool call started'),
  })

  if (codemode?.type !== 'tool') {
    throw new Error('expected a tool part')
  }

  expect(codemode.calls?.[0]?.status).toBe('cancelled')
  expect(stored[1]).toEqual({
    id: 'call-done',
    type: 'tool',
    name: 'read',
    input: '{}',
    output: 'already done',
  })
})

it('keeps the streaming partial answer as the aborted entry a continue reads', () => {
  const { id, replyId } = startReply()
  const transcript = [
    { role: 'user', content: 'explain', timestamp: 1 },
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'first half of the answer' }],
      api: 'openai-completions',
      provider: 'openai',
      model: 'gpt-5',
      usage,
      stopReason: 'aborted',
      timestamp: 2,
    },
  ]
  const parts: ChatPart[] = [{ id: 'p0', type: 'text', text: 'first half of the answer' }]

  chatDatabase()
    .prepare('update messages set transcript = ?, parts = ? where id = ?')
    .run(JSON.stringify(transcript), JSON.stringify(parts), replyId)

  assertSessionIdle(id)

  const row = replyRow(replyId)

  expect(row).toMatchObject({ interrupted: 1, finished: 1 })
  expect(JSON.parse(row.transcript ?? '[]')).toEqual(transcript)
  expect(JSON.parse(row.parts ?? '[]')).toEqual(parts)
})
