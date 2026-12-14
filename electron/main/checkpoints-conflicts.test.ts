import { readFileSync, writeFileSync } from 'node:fs'
import { assert, expect, it } from 'vite-plus/test'
import { capture, checkpointSession } from './checkpoint-fixture.js'
import { applyRollback, commitTurn, openTurn, planRollback } from './checkpoints.js'

const session = checkpointSession()

it('requires confirmation before deleting a created file with later edits', () => {
  const { sessionId, messageId, path } = session()
  const turn = openTurn(sessionId)
  capture(turn, path)
  writeFileSync(path, 'created')
  commitTurn(turn, 1)
  writeFileSync(path, 'manual')

  const plan = planRollback(sessionId, messageId)
  assert(plan)
  expect(plan.files).toMatchObject([{ action: 'delete', conflict: true }])
  expect(() => applyRollback(plan)).toThrow('chat.rollbackChanged')
  expect(readFileSync(path, 'utf8')).toBe('manual')
  expect(applyRollback(plan, plan.confirmation).deleted).toBe(1)
})

it('rejects a stale confirmation before touching any file', () => {
  const { sessionId, messageId, path } = session()
  const other = path + '.other'
  writeFileSync(path, 'original')
  const turn = openTurn(sessionId)
  capture(turn, other)
  writeFileSync(other, 'created')
  capture(turn, path)
  writeFileSync(path, 'edited')
  commitTurn(turn, 1)
  writeFileSync(path, 'manual')
  const preview = planRollback(sessionId, messageId)
  assert(preview?.confirmation)

  writeFileSync(path, 'new edit')
  const plan = planRollback(sessionId, messageId)
  assert(plan)
  expect(() => applyRollback(plan, preview.confirmation)).toThrow('chat.rollbackChanged')
  expect(readFileSync(other, 'utf8')).toBe('created')
  expect(readFileSync(path, 'utf8')).toBe('new edit')
  expect(applyRollback(plan, plan.confirmation).restored).toBe(1)
  expect(readFileSync(path, 'utf8')).toBe('original')
})

it('does not flag a manually restored file as a conflict', () => {
  const { sessionId, messageId, path } = session()
  writeFileSync(path, 'original')
  const turn = openTurn(sessionId)
  capture(turn, path)
  writeFileSync(path, 'edited')
  commitTurn(turn, 1)
  writeFileSync(path, 'original')
  expect(planRollback(sessionId, messageId)?.confirmation).toBeUndefined()
})
