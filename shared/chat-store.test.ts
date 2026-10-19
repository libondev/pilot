import type { ChatSession } from './chat.js'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import {
  deleteChatSession,
  listChatSessions,
  parseChatSession,
  readChatSession,
  sessionsDir,
  writeChatSession,
} from './chat-store.js'

const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
const messageId = '33333333-3333-4333-8333-333333333333'

const session = (id: string, updatedAt: string): ChatSession => ({
  version: 1,
  id,
  title: 'Hello',
  createdAt: '2026-10-19T10:00:00.000Z',
  updatedAt,
  model: { providerId: 'local', modelId: 'llama3.2' },
  messages: [
    {
      id: messageId,
      role: 'user',
      content: 'Hi',
      createdAt: '2026-10-19T10:00:00.000Z',
    },
  ],
})

describe('chat store', () => {
  let dir: string
  const previousHome = process.env.PILOT_HOME

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'pilot-chat-'))
    process.env.PILOT_HOME = dir
  })

  afterEach(() => {
    if (previousHome === undefined) {
      delete process.env.PILOT_HOME
    } else {
      process.env.PILOT_HOME = previousHome
    }

    rmSync(dir, { recursive: true, force: true })
  })

  it('round-trips a session', () => {
    const value = session(first, '2026-10-19T10:00:00.000Z')
    writeChatSession(value)

    expect(readChatSession(first)).toEqual(value)
  })

  it('lists sessions newest first and skips damaged files', () => {
    writeChatSession(session(first, '2026-10-19T10:00:00.000Z'))
    writeChatSession(session(second, '2026-10-19T11:00:00.000Z'))
    mkdirSync(sessionsDir(), { recursive: true })
    writeFileSync(path.join(sessionsDir(), 'broken.json'), '{')

    expect(listChatSessions().map((entry) => entry.id)).toEqual([second, first])
  })

  it('rejects a path that is not a session id', () => {
    expect(() => readChatSession('../escape')).toThrow()
    expect(() => deleteChatSession('../escape')).toThrow()
  })

  it('rejects malformed sessions', () => {
    expect(() => parseChatSession({ version: 1 })).toThrow()
  })

  it('deletes a session', () => {
    writeChatSession(session(first, '2026-10-19T10:00:00.000Z'))
    deleteChatSession(first)

    expect(readChatSession(first)).toBeUndefined()
  })
})
