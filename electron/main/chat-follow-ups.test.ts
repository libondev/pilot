import type { ChatSession } from '../../shared/chat/chat.js'
import type { ModelProvider } from '../../shared/providers/model-provider-schema.js'
import type { Api, Model, Models } from '@earendil-works/pi-ai'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { runtimeOf } from './chat-runtime.js'

const h = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  isThin: vi.fn(),
  suggestChatTitle: vi.fn(),
  readSessionTitleAuto: vi.fn(),
  autoTitleChatSession: vi.fn(),
  addSessionUsage: vi.fn(),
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
vi.mock('./chat-broadcast.js', () => ({
  refreshSession: (...args: unknown[]) => h.refreshSession(...args),
}))
vi.mock('../../shared/chat/chat-store.js', () => ({
  readSessionTitleAuto: (...args: unknown[]) => h.readSessionTitleAuto(...args),
  autoTitleChatSession: (...args: unknown[]) => h.autoTitleChatSession(...args),
  addSessionUsage: (...args: unknown[]) => h.addSessionUsage(...args),
}))

const { schedulePostTurnTitle } = await import('./chat-follow-ups.js')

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
  h.settings['tools.autoTitles'] = true
  h.settings['tools.titleModel'] = ''
  h.isThin.mockReset().mockReturnValue(false)
  h.suggestChatTitle.mockReset().mockResolvedValue({ title: 'Better title', requests: [] })
  h.readSessionTitleAuto.mockReset().mockReturnValue(true)
  h.autoTitleChatSession.mockReset().mockReturnValue(true)
  h.addSessionUsage.mockReset()
  h.refreshSession.mockReset()
})

describe('automatic title after a finished turn', () => {
  it('schedules nothing after a failed turn, an empty answer or without a runtime', () => {
    h.isThin.mockReturnValue(true)

    schedulePostTurnTitle(makeInput('skip-error', { outcome: 'error', error: 'failed' }))
    schedulePostTurnTitle(makeInput('skip-empty', { content: '' }))
    schedulePostTurnTitle(makeInput('skip-runtime', { runtime: undefined }))

    expect(h.suggestChatTitle).not.toHaveBeenCalled()
  })

  it('asks for an automatic title for a thin first prompt and stores it', async () => {
    h.isThin.mockReturnValue(true)

    schedulePostTurnTitle(makeInput('title'))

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
    schedulePostTurnTitle(makeInput('title-off'))
    expect(h.suggestChatTitle).not.toHaveBeenCalled()

    h.settings['tools.autoTitles'] = true
    runtimeOf('title-tried').titleTried = true
    schedulePostTurnTitle(makeInput('title-tried'))
    expect(h.suggestChatTitle).not.toHaveBeenCalled()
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
    h.suggestChatTitle.mockResolvedValue({ title: 'Better title', requests: [request] })

    schedulePostTurnTitle(makeInput('title-usage'))
    await settle()

    expect(h.addSessionUsage).toHaveBeenCalledWith('title-usage', request)
    expect(h.autoTitleChatSession).toHaveBeenCalledWith('title-usage', 'Better title')
    expect(h.refreshSession).toHaveBeenCalledWith('title-usage')
  })
})
