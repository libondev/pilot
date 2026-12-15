import { afterEach, expect, it, vi } from 'vite-plus/test'
import { createChatSession } from './session.js'

const saveDraft = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('../../ipc/electron-api.js', () => ({
  electronApi: {
    chat: {
      draft: async () => ({ agentId: 'old', html: '' }),
      draftImages: async () => [],
      saveDraft,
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
