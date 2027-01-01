import type { ChatPart } from './chat.js'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'
import { toolResultText } from './tool-result.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-pauses-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase } = await import('./chat-db.js')
const { defaultChatContainerId } = await import('./chat.js')
const { startSession } = await import('./chat-store.js')
const {
  clearSessionPauses,
  removeStoredPause,
  rewritePauseResult,
  saveStoredPause,
  storedPauseByRequest,
  storedPauseKinds,
  storedPausesOfSession,
} = await import('./pauses.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

const startReply = () => {
  const id = randomUUID()
  const replyId = randomUUID()

  startSession({
    id,
    containerId: defaultChatContainerId,
    model: { providerId: 'openai', modelId: 'gpt-5' },
    effort: 'off',
    prompt: 'go',
    runId: randomUUID(),
    owner: randomUUID(),
    replyId,
  })

  return { id, replyId }
}

const replyRow = (messageId: string) =>
  chatDatabase().prepare('select parts, transcript from messages where id = ?').get(messageId) as {
    parts: string | null
    transcript: string | null
  }

it('keeps a pause on the reply it belongs to until it is answered or cleared', () => {
  const { id, replyId } = startReply()

  saveStoredPause({
    requestId: 'q-1',
    sessionId: id,
    kind: 'question',
    callId: 'call-ask',
    payload: { questions: [{ header: 'choice' }] },
  })

  expect(storedPauseByRequest('q-1')).toMatchObject({
    sessionId: id,
    messageId: replyId,
    kind: 'question',
    callId: 'call-ask',
    scope: null,
    payload: { questions: [{ header: 'choice' }] },
  })
  expect(storedPauseKinds().get(id)).toBe('question')
  expect(storedPausesOfSession(id, 'question')).toHaveLength(1)
  expect(storedPausesOfSession(id, 'approval')).toEqual([])

  removeStoredPause('q-1')
  expect(storedPauseByRequest('q-1')).toBeUndefined()
  expect(storedPauseKinds().get(id)).toBeUndefined()

  saveStoredPause({
    requestId: 'a-1',
    sessionId: id,
    kind: 'approval',
    callId: 'call-bash',
    payload: { tool: 'bash' },
    scope: 'ls',
  })
  clearSessionPauses(id)
  expect(storedPauseByRequest('a-1')).toBeUndefined()
})

it('writes an answer where the interrupted call stands in the transcript and on its card', () => {
  const { id, replyId } = startReply()
  const transcript = [
    { role: 'user', content: 'go', timestamp: 1 },
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'call-ask', name: 'ask_user', arguments: {} }],
      api: 'openai-completions',
      provider: 'openai',
      model: 'gpt-5',
      usage,
      stopReason: 'toolUse',
      timestamp: 2,
    },
    {
      role: 'toolResult',
      toolCallId: 'call-ask',
      toolName: 'ask_user',
      content: [{ type: 'text', text: 'interrupted' }],
      isError: true,
      timestamp: 3,
    },
  ]
  const parts: ChatPart[] = [
    { id: 'p0', type: 'text', text: 'go' },
    {
      id: 'call-ask',
      type: 'tool',
      name: 'ask_user',
      input: '{}',
      output: 'interrupted',
      isError: true,
    },
  ]

  chatDatabase()
    .prepare('update messages set parts = ?, transcript = ? where id = ?')
    .run(JSON.stringify(parts), JSON.stringify(transcript), replyId)
  saveStoredPause({
    requestId: 'q-2',
    sessionId: id,
    kind: 'question',
    callId: 'call-ask',
    payload: {},
  })

  const pause = storedPauseByRequest('q-2')

  if (!pause) {
    throw new Error('expected a stored pause')
  }

  rewritePauseResult({ pause, toolName: 'ask_user', output: '- choice: A', isError: false })

  const row = replyRow(replyId)
  const entries = JSON.parse(row.transcript ?? '[]') as {
    role: string
    toolCallId?: string
    isError?: boolean
    content: { text?: string }[]
  }[]
  const result = entries.find(
    (entry) => entry.role === 'toolResult' && entry.toolCallId === 'call-ask',
  )

  expect(result?.isError).toBe(false)
  expect(result?.content[0]?.text).toBe(toolResultText('ask_user', '- choice: A'))

  const storedParts = JSON.parse(row.parts ?? '[]') as ChatPart[]

  expect(storedParts[0]).toEqual(parts[0])
  expect(storedParts[1]).toMatchObject({ id: 'call-ask', output: '- choice: A' })

  if (storedParts[1]?.type !== 'tool') {
    throw new Error('expected a tool part')
  }

  expect(storedParts[1].isError).toBeUndefined()
})

it('lists the earliest stored pause kind of every session in one query', () => {
  const first = startReply()
  const second = startReply()
  const idle = startReply()

  saveStoredPause({ requestId: 'k-1', sessionId: first.id, kind: 'question', payload: {} })
  saveStoredPause({ requestId: 'k-2', sessionId: first.id, kind: 'approval', payload: {} })
  saveStoredPause({ requestId: 'k-3', sessionId: second.id, kind: 'approval', payload: {} })

  const kinds = storedPauseKinds()

  expect(kinds.get(first.id)).toBe('question')
  expect(kinds.get(second.id)).toBe('approval')
  expect(kinds.get(idle.id)).toBeUndefined()
})

it('filters storedPauseKinds to the requested session ids', () => {
  const first = startReply()
  const second = startReply()
  const third = startReply()

  saveStoredPause({ requestId: 'f-1', sessionId: first.id, kind: 'question', payload: {} })
  saveStoredPause({ requestId: 'f-2', sessionId: second.id, kind: 'approval', payload: {} })
  saveStoredPause({ requestId: 'f-3', sessionId: third.id, kind: 'question', payload: {} })

  expect(storedPauseKinds([]).size).toBe(0)

  const subset = storedPauseKinds([first.id, second.id])

  expect(subset.get(first.id)).toBe('question')
  expect(subset.get(second.id)).toBe('approval')
  expect(subset.has(third.id)).toBe(false)
})
