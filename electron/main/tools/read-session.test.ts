import type { ToolHost } from './types.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import { closeChatDatabase } from '../../../shared/chat/chat-db.js'
import { deleteChatSession, startSession } from '../../../shared/chat/chat-store.js'
import { defaultChatContainerId } from '../../../shared/chat/chat.js'
import { setDataDirForTest } from '../../../shared/storage/json-file.js'
import { readSessionModule, readSessionName } from './read-session.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-read-session-tool-'))
setDataDirForTest(home)

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const currentId = '44444444-4444-4444-8444-444444444444'
const otherId = '55555555-5555-4555-8555-555555555555'
const owner = 'read-session-tool-test'

const host = {
  sessionId: currentId,
  cwd: home,
  resolvePath: (path: string) => ({ path, location: { connectionId: 'local', path } }),
  roots: [],
  notify: () => undefined,
  ask: async () => ({}),
  setTodos: () => undefined,
} as unknown as ToolHost

beforeEach(() => {
  try {
    deleteChatSession(otherId, owner)
  } catch {
    // ignore missing session
  }

  startSession({
    id: otherId,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt: 'Remember the deploy command',
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })
})

describe('read_session tool', () => {
  it('registers as a lazy chat tool', () => {
    expect(readSessionModule.name).toBe(readSessionName)
    expect(readSessionModule.group).toBe('chat')
    expect(readSessionModule.defaultMode).toBe('lazy')
  })

  it('reads another session and blocks self-read', async () => {
    const tool = readSessionModule.create(host)

    const ok = await tool.execute('call-1', { sessionId: otherId, mode: 'messages' })
    expect(ok.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('Remember the deploy command'),
    })

    const blocked = await tool.execute('call-2', { sessionId: currentId, mode: 'summary' })
    expect((blocked as { isError?: boolean }).isError).toBe(true)
  })
})
