import { readFileSync, writeFileSync } from 'node:fs'
import { assert, expect, it } from 'vite-plus/test'
import { capture, checkpointSession } from './checkpoint-fixture.js'
import { applyRollback, commitTurn, openTurn, planRollback } from './checkpoints.js'

const session = checkpointSession()

it('requires confirmation before deleting a created file with later edits', async () => {
  const { sessionId, messageId, path } = session()
  const turn = openTurn(sessionId)
  await capture(turn, path)
  writeFileSync(path, 'created')
  await commitTurn(turn, 1)
  writeFileSync(path, 'manual')

  const plan = await planRollback(sessionId, messageId)
  assert(plan)
  expect(plan.files).toMatchObject([{ action: 'delete', conflict: true }])
  await expect(applyRollback(plan)).rejects.toThrow('chat.rollbackChanged')
  expect(readFileSync(path, 'utf8')).toBe('manual')
  expect((await applyRollback(plan, plan.confirmation)).deleted).toBe(1)
})

it('rejects a stale confirmation before touching any file', async () => {
  const { sessionId, messageId, path } = session()
  const other = path + '.other'
  writeFileSync(path, 'original')
  const turn = openTurn(sessionId)
  await capture(turn, other)
  writeFileSync(other, 'created')
  await capture(turn, path)
  writeFileSync(path, 'edited')
  await commitTurn(turn, 1)
  writeFileSync(path, 'manual')
  const preview = await planRollback(sessionId, messageId)
  assert(preview?.confirmation)

  writeFileSync(path, 'new edit')
  const plan = await planRollback(sessionId, messageId)
  assert(plan)
  await expect(applyRollback(plan, preview.confirmation)).rejects.toThrow('chat.rollbackChanged')
  expect(readFileSync(other, 'utf8')).toBe('created')
  expect(readFileSync(path, 'utf8')).toBe('new edit')
  expect((await applyRollback(plan, plan.confirmation)).restored).toBe(1)
  expect(readFileSync(path, 'utf8')).toBe('original')
})

it('does not flag a manually restored file as a conflict', async () => {
  const { sessionId, messageId, path } = session()
  writeFileSync(path, 'original')
  const turn = openTurn(sessionId)
  await capture(turn, path)
  writeFileSync(path, 'edited')
  await commitTurn(turn, 1)
  writeFileSync(path, 'original')
  expect((await planRollback(sessionId, messageId))?.confirmation).toBeUndefined()
})
