import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import { updateSessionCompaction } from '../../shared/chat/chat-compaction-store.js'
import { chatDatabase, closeChatDatabase } from '../../shared/chat/chat-db.js'
import { deleteChatSession, renameChatSession, startSession } from '../../shared/chat/chat-store.js'
import { defaultChatContainerId } from '../../shared/chat/chat.js'
import { setDataDirForTest } from '../../shared/storage/json-file.js'
import { buildReferencedSessionsContext, readSessionForTool } from './session-context.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-session-context-'))
setDataDirForTest(home)

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const currentId = '11111111-1111-4111-8111-111111111111'
const targetId = '22222222-2222-4222-8222-222222222222'
const missingId = '33333333-3333-4333-8333-333333333333'
const owner = 'session-context-test'

const seedSession = (id: string, title: string, prompt = 'Hello') => {
  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'test', modelId: 'test' },
    effort: 'off',
    prompt,
    runId: randomUUID(),
    owner,
    replyId: randomUUID(),
  })
  renameChatSession(id, title)
}

const insertFinished = (
  sessionId: string,
  seq: number,
  role: 'user' | 'assistant',
  parts: unknown[],
  display?: string,
) => {
  chatDatabase()
    .prepare(
      `insert into messages (id, session_id, seq, role, parts, created_at, finished, display)
       values (?, ?, ?, ?, ?, ?, 1, ?)`,
    )
    .run(
      randomUUID(),
      sessionId,
      seq,
      role,
      JSON.stringify(parts),
      new Date(Date.UTC(2026, 0, 1, 0, seq)).toISOString(),
      display ?? null,
    )
}

const insertUnfinished = (sessionId: string, seq: number, text: string) => {
  chatDatabase()
    .prepare(
      `insert into messages (id, session_id, seq, role, parts, created_at, finished)
       values (?, ?, ?, 'assistant', ?, ?, 0)`,
    )
    .run(
      randomUUID(),
      sessionId,
      seq,
      JSON.stringify([{ id: randomUUID(), type: 'text', text }]),
      new Date().toISOString(),
    )
}

beforeEach(() => {
  for (const id of [currentId, targetId]) {
    try {
      deleteChatSession(id, owner)
    } catch {
      // session did not exist
    }
  }
})

describe('buildReferencedSessionsContext', () => {
  it('inlines concise sessions whole and omits thinking/unfinished messages', () => {
    seedSession(targetId, 'Naming Plan', 'What should we call the module?')
    insertFinished(targetId, 3, 'assistant', [
      { id: randomUUID(), type: 'thinking', text: 'internal secret thought' },
      { id: randomUUID(), type: 'text', text: 'Call it session-context.ts.' },
      {
        id: randomUUID(),
        type: 'tool',
        name: 'read',
        input: JSON.stringify({ path: 'src/app.ts' }),
        output: 'very long file output',
      },
    ])
    insertUnfinished(targetId, 4, 'still streaming draft')

    const result = buildReferencedSessionsContext({
      currentSessionId: currentId,
      refs: [{ sessionId: targetId, title: 'Old Title' }],
      readSessionAvailable: true,
    })

    expect(result).toContain('mode="full"')
    expect(result).toContain('title="Naming Plan"')
    expect(result).toContain('What should we call the module?')
    expect(result).toContain('Call it session-context.ts.')
    expect(result).toContain('[tool: read src/app.ts -> ok]')
    expect(result).not.toContain('internal secret thought')
    expect(result).not.toContain('very long file output')
    expect(result).not.toContain('still streaming draft')
  })

  it('skips self references and emits missing notice for deleted sessions', () => {
    const result = buildReferencedSessionsContext({
      currentSessionId: currentId,
      refs: [
        { sessionId: currentId, title: 'Self' },
        { sessionId: missingId, title: 'Deleted Chat' },
      ],
      readSessionAvailable: true,
    })

    expect(result).not.toContain(`id="${currentId}"`)
    expect(result).toContain('status="missing"')
    expect(result).toContain('title="Deleted Chat"')
  })

  it('returns index mode with read_session hint for large sessions when tool is reachable', () => {
    seedSession(targetId, 'Big Refactor', 'First question about architecture')
    const bigText = 'Detailed explanation line. '.repeat(250)

    for (let seq = 3; seq <= 10; seq += 1) {
      insertFinished(targetId, seq, seq % 2 === 0 ? 'assistant' : 'user', [
        { id: randomUUID(), type: 'text', text: seq === 10 ? 'Final answer here.' : bigText },
      ])
    }

    updateSessionCompaction(targetId, {
      segments: [
        {
          summary: 'Decided to split the store.',
          coveredSeq: 4,
          createdAt: '2026-01-01T00:00:00Z',
          tools: [],
        },
      ],
      compactedSeq: 4,
      compactedAt: '2026-01-01T00:00:00Z',
      estimatedTokens: 500,
    })

    const result = buildReferencedSessionsContext({
      currentSessionId: currentId,
      refs: [{ sessionId: targetId, title: 'Big Refactor' }],
      readSessionAvailable: true,
    })

    expect(result).toContain('mode="index"')
    expect(result).toContain('Decided to split the store.')
    expect(result).toContain('First question about architecture')
    expect(result).toContain('Final answer here.')
    expect(result).toContain('read_session')
  })

  it('falls back to truncated mode when read_session is unavailable', () => {
    seedSession(targetId, 'Long Chat', 'Initial prompt')
    const bigText = 'Chunk content. '.repeat(350)

    for (let seq = 3; seq <= 8; seq += 1) {
      insertFinished(targetId, seq, seq % 2 === 0 ? 'assistant' : 'user', [
        { id: randomUUID(), type: 'text', text: seq === 8 ? 'Newest conclusion.' : bigText },
      ])
    }

    const result = buildReferencedSessionsContext({
      currentSessionId: currentId,
      refs: [{ sessionId: targetId, title: 'Long Chat' }],
      readSessionAvailable: false,
    })

    expect(result).toContain('mode="truncated"')
    expect(result).toContain('Newest conclusion.')
    expect(result).not.toContain('Use the read_session tool')
  })
})

describe('readSessionForTool', () => {
  it('refuses invalid ids and reading the current conversation', () => {
    expect(
      readSessionForTool({ currentSessionId: currentId, sessionId: 'not-a-uuid', mode: 'messages' })
        .isError,
    ).toBe(true)

    expect(
      readSessionForTool({ currentSessionId: currentId, sessionId: currentId, mode: 'messages' })
        .isError,
    ).toBe(true)
  })

  it('supports summary, paged messages, and SQL-backed search', () => {
    seedSession(targetId, 'API Migration', 'How do we migrate auth?')
    insertFinished(targetId, 3, 'assistant', [
      { id: randomUUID(), type: 'text', text: 'Use token rotation with short TTL.' },
    ])
    insertFinished(targetId, 4, 'user', [
      { id: randomUUID(), type: 'text', text: 'What about refresh cookies?' },
    ])
    insertFinished(targetId, 5, 'assistant', [
      { id: randomUUID(), type: 'text', text: 'Set HttpOnly and SameSite=Lax.' },
    ])

    const summary = readSessionForTool({
      currentSessionId: currentId,
      sessionId: targetId,
      mode: 'summary',
    })
    expect(summary.isError).toBeUndefined()
    expect(summary.text).toContain('How do we migrate auth?')
    expect(summary.text).toContain('What about refresh cookies?')

    const page = readSessionForTool({
      currentSessionId: currentId,
      sessionId: targetId,
      mode: 'messages',
      fromSeq: 1,
      limit: 2,
    })
    expect(page.text).toContain('How do we migrate auth?')
    expect(page.text).toContain('nextFromSeq'.replace('nextFromSeq', 'fromSeq='))

    const search = readSessionForTool({
      currentSessionId: currentId,
      sessionId: targetId,
      mode: 'search',
      query: 'SameSite',
    })
    expect(search.text).toContain('#5 (Assistant)')
    expect(search.text).toContain('SameSite=Lax')
  })
})
