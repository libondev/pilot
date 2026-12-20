import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, vi } from 'vite-plus/test'
import { chatDatabase, closeChatDatabase } from '../../shared/chat/chat-db.js'
import { startSession } from '../../shared/chat/chat-store.js'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { setDataDirForTest } from '../../shared/storage/json-file.js'
import { captureBefore, openTurn } from './checkpoints.js'

vi.mock('./log.js', () => ({ logError: vi.fn() }))

export const checkpointSession = () => {
  const home = mkdtempSync(join(tmpdir(), 'pilot-checkpoints-'))
  setDataDirForTest(home)

  afterAll(() => {
    closeChatDatabase()
    setDataDirForTest(undefined)
    rmSync(home, { recursive: true, force: true })
  })

  return () => {
    const sessionId = randomUUID()
    const path = join(home, sessionId)
    startSession({
      id: sessionId,
      containerId: defaultChatContainerId,
      model: { providerId: 'test', modelId: 'test' },
      effort: 'off',
      prompt: 'edit',
      runId: randomUUID(),
      owner: 'checkpoint-test',
      replyId: randomUUID(),
    })
    const row = chatDatabase()
      .prepare("select id from messages where session_id = ? and role = 'user'")
      .get(sessionId) as { id: string }
    return { sessionId, path, messageId: row.id }
  }
}

export const capture = (turn: ReturnType<typeof openTurn>, file: string) =>
  captureBefore(turn, 'write', { path: file }, (path) => ({
    path,
    location: { connectionId: 'local', path },
    note: null,
  }))
