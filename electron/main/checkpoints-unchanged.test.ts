import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vite-plus/test'
import { chatDatabase } from '../../shared/chat/chat-db.js'
import { startSession } from '../../shared/chat/chat-store.js'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { capture, checkpointSession } from './checkpoint-fixture.js'
import { applyRollback, commitTurn, openTurn, planRollback } from './checkpoints.js'

const session = checkpointSession()

it('keeps failed writes out of rewind and leaves the checkpoint window intact', async () => {
  const { sessionId, messageId, path } = session()
  const turn = openTurn(sessionId)
  writeFileSync(path, 'original')
  await capture(turn, path)
  await capture(turn, path + '.missing')
  expect(await commitTurn(turn, 1)).toEqual([])
  writeFileSync(path, 'manual')
  expect((await planRollback(sessionId, messageId))?.files).toEqual([])
  expect(
    chatDatabase().prepare('select id from checkpoints where session_id = ?').get(sessionId),
  ).toBeUndefined()
})

it('records only changed files in a mixed turn', async () => {
  const { sessionId, messageId, path } = session()
  const turn = openTurn(sessionId)
  await capture(turn, path)
  await capture(turn, path + '.missing')
  writeFileSync(path, 'created')
  await commitTurn(turn, 1)
  expect((await planRollback(sessionId, messageId))?.files.map((file) => file.path)).toEqual([path])
})

it('includes child subagent file edits when rolling back the parent prompt', async () => {
  const { sessionId, messageId, path } = session()
  writeFileSync(path, 'before-child')

  const childId = randomUUID()
  startSession({
    id: childId,
    containerId: defaultChatContainerId,
    parentSessionId: sessionId,
    agentId: 'worker',
    subagentName: 'Worker',
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    prompt: 'edit file',
    runId: randomUUID(),
    owner: 'child-checkpoint-test',
    replyId: randomUUID(),
  })

  const childTurn = openTurn(childId)
  await capture(childTurn, path)
  writeFileSync(path, 'after-child')
  await commitTurn(childTurn, 1)

  const plan = await planRollback(sessionId, messageId)
  expect(plan?.files.map((file) => file.path)).toEqual([path])
  await applyRollback(plan!, plan?.confirmation)
  expect(readFileSync(path, 'utf8')).toBe('before-child')
})
