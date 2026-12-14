import { writeFileSync } from 'node:fs'
import { expect, it } from 'vite-plus/test'
import { chatDatabase } from '../../shared/chat/chat-db.js'
import { capture, checkpointSession } from './checkpoint-fixture.js'
import { commitTurn, openTurn, planRollback } from './checkpoints.js'

const session = checkpointSession()

it('keeps failed writes out of rewind and leaves the checkpoint window intact', () => {
  const { sessionId, messageId, path } = session()
  const turn = openTurn(sessionId)
  writeFileSync(path, 'original')
  capture(turn, path)
  capture(turn, path + '.missing')
  expect(commitTurn(turn, 1)).toEqual([])
  writeFileSync(path, 'manual')
  expect(planRollback(sessionId, messageId)?.files).toEqual([])
  expect(
    chatDatabase().prepare('select id from checkpoints where session_id = ?').get(sessionId),
  ).toBeUndefined()
})

it('records only changed files in a mixed turn', () => {
  const { sessionId, messageId, path } = session()
  const turn = openTurn(sessionId)
  capture(turn, path)
  capture(turn, path + '.missing')
  writeFileSync(path, 'created')
  commitTurn(turn, 1)
  expect(planRollback(sessionId, messageId)?.files.map((file) => file.path)).toEqual([path])
})
