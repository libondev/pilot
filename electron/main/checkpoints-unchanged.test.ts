import { writeFileSync } from 'node:fs'
import { expect, it } from 'vite-plus/test'
import { chatDatabase } from '../../shared/chat/chat-db.js'
import { capture, checkpointSession } from './checkpoint-fixture.js'
import { commitTurn, openTurn, planRollback } from './checkpoints.js'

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
