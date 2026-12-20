import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { AppError } from '../core/app-error.js'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-variant-store-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const { beginRegenerateRun, finishRun, readChatSession, startSession } =
  await import('./chat-store.js')
const { switchReplyVariant } = await import('./chat-variant-store.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const owner = 'variant-test'

const begin = () => {
  const id = randomUUID()
  const runId = randomUUID()
  const replyId = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Explain the parser',
    runId,
    owner,
    replyId,
  })

  return { id, runId, replyId }
}

const textPart = (text: string) => [{ id: randomUUID(), type: 'text' as const, text }]

const replyOf = (id: string, replyId: string) =>
  readChatSession(id)?.messages.find((message) => message.id === replyId)

it('switches between archived reply versions and ignores out-of-range directions', () => {
  const { id, runId, replyId } = begin()

  finishRun({ runId, owner, outcome: 'done', parts: textPart('first answer') })
  const nextRun = randomUUID()

  beginRegenerateRun({ sessionId: id, runId: nextRun, owner })
  finishRun({ runId: nextRun, owner, outcome: 'done', parts: textPart('second answer') })
  expect(replyOf(id, replyId)).toMatchObject({
    content: 'second answer',
    variantIndex: 1,
    variantCount: 2,
  })

  switchReplyVariant({ sessionId: id, messageId: replyId, direction: -1 })
  expect(replyOf(id, replyId)).toMatchObject({
    content: 'first answer',
    variantIndex: 0,
    variantCount: 2,
  })

  switchReplyVariant({ sessionId: id, messageId: replyId, direction: 1 })
  expect(replyOf(id, replyId)).toMatchObject({
    content: 'second answer',
    variantIndex: 1,
    variantCount: 2,
  })

  switchReplyVariant({ sessionId: id, messageId: replyId, direction: 1 })
  expect(replyOf(id, replyId)).toMatchObject({
    content: 'second answer',
    variantIndex: 1,
    variantCount: 2,
  })
})

it('restores the archived answer when a regenerate ends without a result', () => {
  const { id, runId, replyId } = begin()

  finishRun({ runId, owner, outcome: 'done', parts: textPart('kept answer') })
  const nextRun = randomUUID()

  beginRegenerateRun({ sessionId: id, runId: nextRun, owner })
  finishRun({ runId: nextRun, owner, outcome: 'aborted' })

  expect(replyOf(id, replyId)).toMatchObject({
    content: 'kept answer',
    variantIndex: 0,
    variantCount: 1,
  })
  const archived = chatDatabase()
    .prepare('select count(*) as count from reply_variants where session_id = ?')
    .get(id) as { count: number }
  expect(archived.count).toBe(0)
})

it('rejects switching a message that is not an assistant reply', () => {
  const { id } = begin()
  const prompt = readChatSession(id)?.messages.find((message) => message.role === 'user')

  expect(() =>
    switchReplyVariant({ sessionId: id, messageId: prompt?.id ?? '', direction: 1 }),
  ).toThrow(AppError)
})
