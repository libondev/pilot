import type { ChatMessage, ChatSession } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { ReplyWriter } from './chat-reply.js'
import type { ChatRun } from './chat-runtime.js'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { runtimeOf } from './chat-runtime.js'

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  isThin: vi.fn(),
  suggestChatTitle: vi.fn(),
  suggestReplies: vi.fn(),
  readSessionTitleAuto: vi.fn(),
  autoTitleChatSession: vi.fn(),
  readChatSession: vi.fn(),
  addSessionUsage: vi.fn(),
  saveReplyParts: vi.fn(),
  emitMessages: vi.fn(),
  emitState: vi.fn(),
  messageRefOf: vi.fn(),
  refreshSession: vi.fn(),
}))

vi.mock('./settings-store.js', () => ({
  currentSettings: () => h.settings,
}))
vi.mock('./subagent.js', () => ({
  configuredModelOf: (input: { fallback: unknown }) => input.fallback,
}))
vi.mock('./chat-title.js', () => ({
  isThinTitlePrompt: (...args: unknown[]) => h.isThin(...args),
  suggestChatTitle: (...args: unknown[]) => h.suggestChatTitle(...args),
}))
vi.mock('./chat-suggestions.js', () => ({
  suggestReplies: (...args: unknown[]) => h.suggestReplies(...args),
}))
vi.mock('./chat-broadcast.js', () => ({
  emitMessages: (...args: unknown[]) => h.emitMessages(...args),
  emitState: (...args: unknown[]) => h.emitState(...args),
  messageRefOf: (...args: unknown[]) => h.messageRefOf(...args),
  refreshSession: (...args: unknown[]) => h.refreshSession(...args),
}))
vi.mock('../../shared/chat/chat-store.js', () => ({
  readSessionTitleAuto: (...args: unknown[]) => h.readSessionTitleAuto(...args),
  autoTitleChatSession: (...args: unknown[]) => h.autoTitleChatSession(...args),
  readChatSession: (...args: unknown[]) => h.readChatSession(...args),
  addSessionUsage: (...args: unknown[]) => h.addSessionUsage(...args),
  saveReplyParts: (...args: unknown[]) => h.saveReplyParts(...args),
}))

const { scheduleFollowUps } = await import('./chat-follow-ups.js')

const provider = {
  id: 'test',
  name: 'Test',
  baseUrl: 'http://localhost',
  protocol: 'openai-completions',
  auth: 'none',
  models: [{ id: 'm', name: 'M' }],
} as ModelProvider

const models = {} as Models
const model = { id: 'm', name: 'M', provider: 'test' } as Model<Api>
const runtime = { models, model }

const makeSession = (id: string): ChatSession =>
  ({
    id,
    containerId: 'workspace',
    agentId: null,
    title: 'Chat',
    titleAuto: true,
    createdAt: '2026-12-19T00:00:00.000Z',
    updatedAt: '2026-12-19T00:00:00.000Z',
    model: { providerId: 'test', modelId: 'm' },
    effort: 'off',
    messages: [
      {
        id: 'u1',
        role: 'user',
        seq: 1,
        content: 'fix the login',
        createdAt: '2026-12-19T00:00:00.000Z',
      },
    ],
    history: { hasEarlier: false, entries: [] },
    todos: [],
  }) as ChatSession

const makeInput = (id: string, overrides: Record<string, unknown> = {}) => ({
  session: makeSession(id),
  runId: `${id}-run`,
  run: { controller: new AbortController(), parts: [], hookContext: [] } as ChatRun,
  reply: { parts: () => [] } as unknown as ReplyWriter,
  providers: [provider],
  provider,
  runtime,
  outcome: 'done' as const,
  error: undefined,
  content: 'the answer',
  ...overrides,
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  h.settings['tools.followUpSuggestions'] = true
  h.settings['tools.autoTitles'] = true
  h.settings['tools.titleModel'] = ''
  h.settings['tools.suggestionModel'] = ''
  h.isThin.mockReset().mockReturnValue(false)
  h.suggestChatTitle.mockReset().mockResolvedValue({ title: 'Better title', requests: [] })
  h.suggestReplies.mockReset().mockResolvedValue({ items: [], requests: [] })
  h.readSessionTitleAuto.mockReset().mockReturnValue(true)
  h.autoTitleChatSession.mockReset().mockReturnValue(true)
  h.readChatSession.mockReset().mockReturnValue(undefined)
  h.addSessionUsage.mockReset()
  h.saveReplyParts.mockReset()
  h.emitMessages.mockReset()
  h.emitState.mockReset()
  h.messageRefOf.mockReset().mockImplementation((message: unknown) => message)
  h.refreshSession.mockReset()
})

describe('follow-ups after a finished turn', () => {
  it('schedules nothing after a failed turn, an empty answer or without a runtime', () => {
    scheduleFollowUps(makeInput('skip-error', { outcome: 'error', error: 'failed' }))
    scheduleFollowUps(makeInput('skip-empty', { content: '' }))
    scheduleFollowUps(makeInput('skip-runtime', { runtime: undefined }))

    expect(h.suggestChatTitle).not.toHaveBeenCalled()
    expect(h.suggestReplies).not.toHaveBeenCalled()
  })

  it('proposes follow-up chips for a finished reply when enabled', async () => {
    const input = makeInput('chips')

    scheduleFollowUps(input)
    await settle()

    expect(h.suggestReplies).toHaveBeenCalledTimes(1)
    expect(h.suggestReplies).toHaveBeenCalledWith({
      prompt: 'fix the login',
      answer: 'the answer',
      models,
      model,
      provider,
      sessionId: 'chips',
      signal: expect.any(AbortSignal),
    })
    expect(runtimeOf('chips').suggestion).toBeUndefined()
    expect(h.saveReplyParts).not.toHaveBeenCalled()
    expect(h.emitMessages).not.toHaveBeenCalled()
  })

  it('skips chips when follow-up suggestions are off', () => {
    h.settings['tools.followUpSuggestions'] = false

    scheduleFollowUps(makeInput('chips-off'))

    expect(h.suggestReplies).not.toHaveBeenCalled()
  })

  it('asks for an automatic title for a thin first prompt and stores it', async () => {
    h.isThin.mockReturnValue(true)
    h.settings['tools.followUpSuggestions'] = false

    scheduleFollowUps(makeInput('title'))

    expect(h.suggestChatTitle).toHaveBeenCalledWith({
      prompt: 'fix the login',
      reply: 'the answer',
      models,
      model,
      provider,
      signal: expect.any(AbortSignal),
    })

    await settle()

    expect(h.autoTitleChatSession).toHaveBeenCalledWith('title', 'Better title')
    expect(h.refreshSession).toHaveBeenCalledWith('title')
    expect(runtimeOf('title').title).toBeUndefined()
  })

  it('does not schedule a title when automatic titles are off or already tried', () => {
    h.isThin.mockReturnValue(true)
    h.settings['tools.autoTitles'] = false
    scheduleFollowUps(makeInput('title-off'))
    expect(h.suggestChatTitle).not.toHaveBeenCalled()

    h.settings['tools.autoTitles'] = true
    runtimeOf('title-tried').titleTried = true
    scheduleFollowUps(makeInput('title-tried'))
    expect(h.suggestChatTitle).not.toHaveBeenCalled()
  })

  it('stores the chips on the reply they belong to and broadcasts it', async () => {
    const id = 'chips-store'
    const input = makeInput(id)
    const items = [{ label: 'Next', text: 'What next?' }]
    const reply = {
      id: 'r1',
      role: 'assistant',
      seq: 2,
      content: 'the answer',
      createdAt: '2026-12-19T00:00:00.000Z',
      parts: [{ id: 'p1', type: 'text', text: 'the answer' }],
    } as ChatMessage
    const latest = {
      ...makeSession(id),
      messages: [...makeSession(id).messages, reply],
    }
    const run = {
      controller: new AbortController(),
      parts: [],
      hookContext: [],
      replyId: 'r1',
    } as ChatRun

    h.suggestReplies.mockResolvedValue({ items, requests: [] })
    h.readChatSession.mockReturnValue(latest)
    input.run = run as unknown as ReturnType<typeof makeInput>['run']

    scheduleFollowUps(input)
    await settle()
    await settle()

    expect(h.saveReplyParts).toHaveBeenCalledWith(`${id}-run`, [
      ...reply.parts!,
      { id: 'suggestions', type: 'suggestions', items },
    ])
    expect(h.messageRefOf).toHaveBeenCalledWith(reply)
    expect(h.emitMessages).toHaveBeenCalledWith(id, [{ op: 'replace', message: reply }])
    expect(h.emitState).toHaveBeenCalledWith(latest)
  })

  it('records suggestion usage at session level even when no chips are stored', async () => {
    const request = {
      input: 100,
      cacheRead: 0,
      cacheWrite: 0,
      output: 20,
      totalTokens: 120,
      model: { providerId: 'test', modelId: 'm' },
    }

    h.suggestReplies.mockResolvedValue({ items: [], requests: [request] })

    scheduleFollowUps(makeInput('chips-usage'))
    await settle()

    expect(h.addSessionUsage).toHaveBeenCalledWith('chips-usage', request)
    expect(h.refreshSession).toHaveBeenCalledWith('chips-usage')
  })

  it('records title usage at session level', async () => {
    const request = {
      input: 50,
      cacheRead: 0,
      cacheWrite: 0,
      output: 10,
      totalTokens: 60,
      model: { providerId: 'test', modelId: 'm' },
    }

    h.isThin.mockReturnValue(true)
    h.settings['tools.followUpSuggestions'] = false
    h.suggestChatTitle.mockResolvedValue({ title: 'Better title', requests: [request] })

    scheduleFollowUps(makeInput('title-usage'))
    await settle()

    expect(h.addSessionUsage).toHaveBeenCalledWith('title-usage', request)
    expect(h.autoTitleChatSession).toHaveBeenCalledWith('title-usage', 'Better title')
    expect(h.refreshSession).toHaveBeenCalledWith('title-usage')
  })
})
