import type { ChatMessage } from '../../../shared/chat/chat.js'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { createChatSession } from './session.js'

const saveDraft = vi.hoisted(() => vi.fn(async () => undefined))
const saveDraftImages = vi.hoisted(() => vi.fn(async () => undefined))
const duplicateChat = vi.hoisted(() =>
  vi.fn(async () => ({
    id: 'fork',
    state: {
      session: {
        id: 'fork',
        containerId: 'workspace',
        agentId: 'old',
        title: 'forked',
        titleAuto: false,
        createdAt: '2026-12-19T00:00:00.000Z',
        updatedAt: '2026-12-19T00:00:00.000Z',
        model: null,
        messages: [],
        history: { hasEarlier: false, entries: [] },
      },
      revision: 1,
    },
    origins: { 'fork-msg': 'old-msg' },
  })),
)

vi.mock('../../ipc/electron-api.js', () => ({
  electronApi: {
    chat: {
      draft: async () => ({ agentId: 'old', html: '' }),
      draftImages: async () => [],
      saveDraft,
      saveDraftImages,
      duplicate: duplicateChat,
      setActive: vi.fn(),
    },
  },
}))
vi.mock('../use-app-settings.js', () => ({
  appSettings: { value: { draftIds: { workspace: 'draft' }, chatEfforts: {}, chatModel: '' } },
  setSetting: vi.fn(),
}))
vi.mock('../../i18n/errors.js', () => ({ errorText: String }))
vi.mock('./state.js', () => ({ rememberLastChat: vi.fn(), requestError: { value: '' } }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  saveDraft.mockClear()
  saveDraftImages.mockClear()
  duplicateChat.mockClear()
})

it('keeps the latest agent and model when typing has queued a draft save', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  const chat = createChatSession()
  await chat.open('draft')
  chat.setComposer('first')
  chat.setAgent(null)
  vi.runOnlyPendingTimers()
  expect(saveDraft).toHaveBeenLastCalledWith('draft', 'first', 'workspace', null, null)

  const model = { providerId: 'test', modelId: 'new' }
  chat.setComposer('second')
  await chat.setModel(model)
  chat.release()
  expect(saveDraft).toHaveBeenLastCalledWith('draft', 'second', 'workspace', null, model)
})

it('forks the conversation with the box’s draft moved to the copy', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  const chat = createChatSession()
  await chat.open('draft')
  chat.setComposer('carry me', '<p>carry me</p>')
  chat.addAttachments([{ mimeType: 'image/png', data: 'aGk=' }])
  saveDraft.mockClear()
  saveDraftImages.mockClear()

  await chat.duplicate(3)

  expect(duplicateChat).toHaveBeenCalledWith('draft', 3)
  expect(saveDraft).toHaveBeenCalledWith('fork', '<p>carry me</p>', 'workspace', 'old', null)
  expect(saveDraft).toHaveBeenCalledWith('draft', '', 'workspace', null, null)
  expect(saveDraftImages).toHaveBeenCalledWith('fork', [
    expect.objectContaining({ mimeType: 'image/png', data: 'aGk=' }),
  ])
  expect(saveDraftImages).toHaveBeenCalledWith('draft', [])
  chat.release()
})

it('opens the fork from the state the copy came back with, without a loading mask', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  const chat = createChatSession()
  await chat.open('draft')
  chat.setComposer('carry me', '<p>carry me</p>')

  expect(await chat.duplicate(3)).toBe('fork')

  const opening = chat.open('fork')
  expect(chat.loading.value).toBe(false)
  expect(chat.chat.value?.session.id).toBe('fork')
  expect(chat.composer.value).toBe('carry me')
  expect(chat.rowKeyOf({ id: 'fork-msg' } as ChatMessage)).toBe('old-msg')
  await opening
  chat.release()
})
