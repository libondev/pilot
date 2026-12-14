import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { assert, expect, it } from 'vite-plus/test'
import { capture, checkpointSession } from './checkpoint-fixture.js'
import { applyRollback, commitTurn, openTurn, planRollback } from './checkpoints.js'

const session = checkpointSession()

it.skipIf(process.platform === 'win32')('preserves executable permissions on restore', () => {
  const { sessionId, messageId, path } = session()
  writeFileSync(path, 'original')
  chmodSync(path, 0o750)
  const turn = openTurn(sessionId)
  capture(turn, path)
  writeFileSync(path, 'edited')
  commitTurn(turn, 1)

  const plan = planRollback(sessionId, messageId)
  assert(plan)
  expect(applyRollback(plan).restored).toBe(1)
  expect(readFileSync(path, 'utf8')).toBe('original')
  expect(statSync(path).mode & 0o777).toBe(0o750)
})
