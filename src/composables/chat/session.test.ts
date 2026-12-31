import type { ChatMessage, ChatPart, ChatSessionState } from '../../../shared/chat/chat.js'
import { Node, parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { createChatSession, useCurrentChatSession } from './session.js'

const h = vi.hoisted(() => {
  const settings = {
    value: {
      draftIds: { workspace: 'draft' } as Record<string, string>,
      chatEfforts: {} as Record<string, string>,
      chatModel: '',
      chatAgent: '',
    },
  }
  const setSetting = vi.fn(async (key: string, value: unknown) => {
    if (key === 'draftIds') {
      settings.value.draftIds = value as Record<string, string>
    } else if (key === 'chatModel') {
      settings.value.chatModel = typeof value === 'string' ? value : ''
    } else if (key === 'chatAgent') {
      settings.value.chatAgent = typeof value === 'string' ? value : ''
    } else if (key === 'chatEfforts') {
      settings.value.chatEfforts = value as Record<string, string>
    }
  })
  const requestError = { value: '' }
  const ensureImage = vi.fn()
  const api = {
    draft: vi.fn(),
    draftImages: vi.fn(),
    saveDraft: vi.fn(),
    saveDraftImages: vi.fn(),
    duplicate: vi.fn(),
    setActive: vi.fn(),
    get: vi.fn(),
    start: vi.fn(),
    send: vi.fn(),
    enqueue: vi.fn(),
    steer: vi.fn(),
    abort: vi.fn(),
    editResend: vi.fn(),
    markRead: vi.fn(),
    earlier: vi.fn(),
  }
  const files = { mention: vi.fn() }
  const log = { error: vi.fn() }
  const sessionById = new Map<string, { unread: boolean }>()

  return { api, files, log, ensureImage, settings, setSetting, requestError, sessionById }
})

vi.mock('../../ipc/electron-api.js', () => ({
  electronApi: { chat: h.api, files: h.files, log: h.log },
}))
vi.mock('../use-app-settings.js', () => ({ appSettings: h.settings, setSetting: h.setSetting }))
vi.mock('../../i18n/errors.js', () => ({ errorText: String }))
vi.mock('./state.js', () => ({
  rememberLastChat: vi.fn(),
  requestError: h.requestError,
  sessionById: { value: h.sessionById },
}))
vi.mock('./images.js', () => ({
  ensureImage: (...args: unknown[]) => h.ensureImage(...args),
}))

const model = { providerId: 'test', modelId: 'm' }

const sessionState = (
  id: string,
  overrides: {
    streaming?: boolean
    revision?: number
    containerId?: string
    messages?: ChatMessage[]
    hasEarlier?: boolean
    updatedAt?: string
  } = {},
): ChatSessionState => {
  const {
    streaming = false,
    revision = 1,
    containerId = 'workspace',
    messages = [],
    hasEarlier = false,
    updatedAt = '2026-12-19T00:00:00.000Z',
  } = overrides

  return {
    session: {
      id,
      containerId,
      agentId: null,
      title: id,
      titleAuto: false,
      createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt,
      model,
      effort: 'off',
      messages,
      history: { hasEarlier, entries: [] },
      todos: [],
    },
    revision,
    streaming,
    compacting: false,
    queue: [],
    parts: [],
  }
}

const forkState = {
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
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

const stubDocument = () => {
  vi.stubGlobal('document', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('Node', Node)
  vi.stubGlobal(
    'DOMParser',
    class {
      parseFromString(html: string) {
        return { body: parseHTML(`<html>${html}</html>`).document.body }
      }
    },
  )
}

beforeEach(() => {
  h.settings.value = {
    draftIds: { workspace: 'draft' },
    chatEfforts: {},
    chatModel: '',
    chatAgent: '',
  }
  h.requestError.value = ''
  h.ensureImage.mockReset().mockResolvedValue(undefined)

  h.api.draft.mockReset()
  h.api.draft.mockImplementation(async () => ({ agentId: 'old', html: '' }))
  h.api.draftImages.mockReset()
  h.api.draftImages.mockImplementation(async () => [])
  h.api.saveDraft.mockReset()
  h.api.saveDraft.mockImplementation(async () => undefined)
  h.api.saveDraftImages.mockReset()
  h.api.saveDraftImages.mockImplementation(async () => undefined)
  h.api.duplicate.mockReset()
  h.api.duplicate.mockImplementation(async () => forkState)
  h.api.setActive.mockReset()
  h.api.get.mockReset()
  h.api.get.mockImplementation(async () => null)
  h.api.start.mockReset()
  h.api.start.mockImplementation(async () => null)
  h.api.send.mockReset()
  h.api.send.mockImplementation(async () => null)
  h.api.enqueue.mockReset()
  h.api.enqueue.mockImplementation(async () => undefined)
  h.api.steer.mockReset()
  h.api.steer.mockImplementation(async () => false)
  h.api.abort.mockReset()
  h.api.abort.mockImplementation(async () => true)
  h.api.editResend.mockReset()
  h.api.editResend.mockImplementation(async () => null)
  h.api.markRead.mockReset()
  h.api.markRead.mockImplementation(async () => undefined)
  h.api.earlier.mockReset()
  h.api.earlier.mockImplementation(async () => ({ messages: [], hasEarlier: false }))
  h.files.mention.mockReset()
  h.log.error.mockReset()
  h.setSetting.mockClear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('appends resolved file mentions to the composer and requests focus', async () => {
  stubDocument()
  const chat = createChatSession()
  await chat.open('draft')
  chat.setComposer('check', 'check')
  h.files.mention.mockResolvedValue(['/workspace/src/app.ts'])
  const focus = chat.composerFocus.value

  expect(await chat.addMentions(['/workspace/src/app.ts'], 'wsl-1')).toBe(true)
  expect(h.files.mention).toHaveBeenCalledWith(['/workspace/src/app.ts'], 'wsl-1')
  expect(chat.composerHtml.value).toBe(
    'check <mention key="/workspace/src/app.ts">/workspace/src/app.ts</mention>',
  )
  expect(chat.composerFocus.value).toBe(focus + 1)

  chat.release()
})

it('keeps the latest agent and model when typing has queued a draft save', async () => {
  vi.useFakeTimers()
  stubDocument()
  const chat = createChatSession()
  await chat.open('draft')
  chat.setComposer('first')
  chat.setAgent(null)
  vi.runOnlyPendingTimers()
  expect(h.api.saveDraft).toHaveBeenLastCalledWith('draft', 'first', 'workspace', null, null, null)

  const nextModel = { providerId: 'test', modelId: 'new' }
  chat.setComposer('second')
  await chat.setModel(nextModel)
  chat.release()
  expect(h.api.saveDraft).toHaveBeenLastCalledWith(
    'draft',
    'second',
    'workspace',
    null,
    nextModel,
    null,
  )
})

it('forks the conversation with the box’s draft moved to the copy', async () => {
  vi.useFakeTimers()
  stubDocument()
  const chat = createChatSession()
  await chat.open('draft')
  chat.setComposer('carry me', '<p>carry me</p>')
  chat.addAttachments([{ mimeType: 'image/png', data: 'aGk=' }])
  h.api.saveDraft.mockClear()
  h.api.saveDraftImages.mockClear()

  await chat.duplicate(3)

  expect(h.api.duplicate).toHaveBeenCalledWith('draft', 3)
  expect(h.api.saveDraft).toHaveBeenCalledWith(
    'fork',
    '<p>carry me</p>',
    'workspace',
    'old',
    null,
    null,
  )
  expect(h.api.saveDraft).toHaveBeenCalledWith('draft', '', 'workspace', null, null)
  expect(h.api.saveDraftImages).toHaveBeenCalledWith('fork', [
    expect.objectContaining({ mimeType: 'image/png', data: 'aGk=' }),
  ])
  expect(h.api.saveDraftImages).toHaveBeenCalledWith('draft', [])
  chat.release()
})

it('opens the fork from the state the copy came back with, without a loading mask', async () => {
  vi.useFakeTimers()
  stubDocument()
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

describe('opening and events', () => {
  it('keeps the newest open when an older read resolves later', async () => {
    stubDocument()
    const slow = deferred<ChatSessionState>()

    h.sessionById.clear()
    h.sessionById.set('fast', { unread: true })
    h.sessionById.set('slow', { unread: true })
    h.api.get.mockImplementationOnce(() => slow.promise)
    h.api.get.mockResolvedValueOnce(sessionState('fast'))

    const chat = createChatSession()
    const first = chat.open('slow')
    const second = chat.open('fast')

    await second
    expect(chat.chat.value?.session.id).toBe('fast')
    expect(chat.loading.value).toBe(false)

    slow.resolve(sessionState('slow'))
    await first

    expect(chat.chat.value?.session.id).toBe('fast')
    expect(h.api.markRead).toHaveBeenCalledWith('fast')
    expect(h.api.markRead).not.toHaveBeenCalledWith('slow')
    chat.release()
  })

  it('keeps the streamed revision when revalidate reads an older snapshot', async () => {
    stubDocument()
    h.api.get.mockResolvedValueOnce(sessionState('s1', { revision: 2 }))

    const chat = createChatSession()
    await chat.open('s1')

    const part: ChatPart = { id: 'p1', type: 'text', text: 'hi' }
    chat.handleEvent({ type: 'part', sessionId: 's1', revision: 5, part })
    expect(chat.chat.value?.revision).toBe(5)
    expect(chat.parts.value).toEqual([part])

    h.api.get.mockResolvedValueOnce(sessionState('s1', { revision: 2 }))
    await chat.revalidate('s1')
    expect(chat.chat.value?.revision).toBe(5)
    expect(chat.parts.value).toEqual([part])
    chat.release()
  })

  it('drops an earlier page when the loaded window changed while it was read', async () => {
    stubDocument()
    const first: ChatMessage = {
      id: 'm5',
      role: 'user',
      seq: 5,
      content: 'five',
      createdAt: '2026-12-19T00:00:00.000Z',
    }

    h.api.get.mockResolvedValueOnce(sessionState('s1', { messages: [first], hasEarlier: true }))

    const page = deferred<{ messages: ChatMessage[]; hasEarlier: boolean }>()

    h.api.earlier.mockImplementationOnce(() => page.promise)

    const chat = createChatSession()
    await chat.open('s1')

    const loading = chat.loadEarlier()

    expect(chat.loadingEarlier.value).toBe(true)
    chat.handleEvent({
      type: 'messages',
      sessionId: 's1',
      revision: 2,
      ops: [
        {
          op: 'reset',
          messages: [
            {
              id: 'm9',
              role: 'user',
              seq: 9,
              content: 'nine',
              createdAt: '2026-12-19T00:00:00.000Z',
            } as ChatMessage,
          ],
          history: { hasEarlier: false, entries: [] },
        },
      ],
    })

    page.resolve({
      messages: [
        {
          id: 'm4',
          role: 'user',
          seq: 4,
          content: 'four',
          createdAt: '2026-12-19T00:00:00.000Z',
        } as ChatMessage,
      ],
      hasEarlier: true,
    })
    await loading

    expect(chat.chat.value?.session.messages.map((message) => message.seq)).toEqual([9])
    expect(chat.loadingEarlier.value).toBe(false)
    chat.release()
  })

  it('invokes beforeCommit synchronously right before state updates and skips it when superseded', async () => {
    stubDocument()
    const first: ChatMessage = {
      id: 'm5',
      role: 'user',
      seq: 5,
      content: 'five',
      createdAt: '2026-12-19T00:00:00.000Z',
    }
    const earlier: ChatMessage = {
      id: 'm4',
      role: 'user',
      seq: 4,
      content: 'four',
      createdAt: '2026-12-19T00:00:00.000Z',
    }

    h.api.get.mockResolvedValueOnce(sessionState('s1', { messages: [first], hasEarlier: true }))
    h.api.earlier.mockResolvedValueOnce({ messages: [earlier], hasEarlier: false })

    const chat = createChatSession()
    await chat.open('s1')

    let countBeforeCommit = -1
    await chat.loadEarlier({
      beforeCommit: () => {
        countBeforeCommit = chat.chat.value?.session.messages.length ?? -1
      },
    })

    expect(countBeforeCommit).toBe(1)
    expect(chat.chat.value?.session.messages.map((message) => message.seq)).toEqual([4, 5])

    // Superseded load must never invoke beforeCommit.
    h.api.get.mockResolvedValueOnce(sessionState('s2', { messages: [first], hasEarlier: true }))
    const slow = deferred<{ messages: ChatMessage[]; hasEarlier: boolean }>()
    h.api.earlier.mockImplementationOnce(() => slow.promise)
    await chat.open('s2')

    const beforeCommit = vi.fn()
    const pending = chat.loadEarlier({ beforeCommit })
    chat.handleEvent({
      type: 'messages',
      sessionId: 's2',
      revision: 2,
      ops: [
        {
          op: 'reset',
          messages: [
            {
              id: 'm9',
              role: 'user',
              seq: 9,
              content: 'nine',
              createdAt: '2026-12-19T00:00:00.000Z',
            } as ChatMessage,
          ],
          history: { hasEarlier: false, entries: [] },
        },
      ],
    })
    slow.resolve({ messages: [earlier], hasEarlier: false })
    await pending

    expect(beforeCommit).not.toHaveBeenCalled()
    chat.release()
  })
})

describe('draft saving and sending', () => {
  it('clears the box and cancels the queued draft save when sending', async () => {
    vi.useFakeTimers()
    stubDocument()
    const chat = createChatSession()
    await chat.open('draft')
    await chat.setModel(model)
    chat.setComposer('hello')
    h.api.start.mockResolvedValueOnce(sessionState('draft'))
    h.api.saveDraft.mockClear()

    expect(await chat.send('hello')).toBe('draft')
    expect(chat.composer.value).toBe('')
    expect(chat.draft.value).toBe(false)
    expect(h.api.start).toHaveBeenCalledWith(
      'draft',
      'workspace',
      'old',
      model,
      'default',
      'hello',
      [],
      undefined,
      undefined,
      null,
      undefined,
    )

    vi.advanceTimersByTime(500)
    expect(h.api.saveDraft).toHaveBeenCalledTimes(1)
    expect(h.api.saveDraft).toHaveBeenLastCalledWith('draft', '', 'workspace', 'old', model, null)
    chat.release()
  })

  it('keeps earlier loaded message references on incremental send and pages on new open', async () => {
    stubDocument()
    const message = (id: string, seq: number): ChatMessage => ({
      id,
      role: seq % 2 ? 'user' : 'assistant',
      seq,
      content: id,
      createdAt: '2026-12-19T00:00:00.000Z',
    })
    const older = message('m1', 1)
    const middle = message('m2', 2)
    const latest = message('m3', 3)
    const sent = message('m4', 4)

    h.api.get.mockResolvedValueOnce(sessionState('s1', { messages: [latest], hasEarlier: true }))
    h.api.earlier.mockResolvedValueOnce({ messages: [older, middle], hasEarlier: false })

    const chat = createChatSession()
    await chat.open('s1')
    expect(h.api.get).toHaveBeenLastCalledWith('s1')
    await chat.loadEarlier()
    expect(chat.chat.value?.session.messages.map((entry) => entry.id)).toEqual(['m1', 'm2', 'm3'])

    h.api.send.mockImplementationOnce(async () => {
      chat.handleEvent({
        type: 'messages',
        sessionId: 's1',
        revision: 2,
        ops: [{ op: 'append', message: sent }],
      })
    })

    expect(await chat.send('继续')).toBe('s1')
    const afterSend = chat.chat.value?.session.messages ?? []
    expect(afterSend.map((entry) => entry.id)).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(afterSend[0]).toBe(older)
    expect(afterSend[1]).toBe(middle)
    expect(afterSend[2]).toBe(latest)
    expect(chat.chat.value?.session.history.hasEarlier).toBe(false)

    h.api.get.mockResolvedValueOnce(sessionState('s2', { messages: [sent], hasEarlier: true }))
    await chat.open('s2')
    expect(h.api.get).toHaveBeenLastCalledWith('s2')
    expect(chat.chat.value?.session.messages.map((entry) => entry.id)).toEqual(['m4'])
    expect(chat.chat.value?.session.history.hasEarlier).toBe(true)
    chat.release()
  })

  it('requests fromSeq on resync and revalidate for an open session', async () => {
    vi.useFakeTimers()
    stubDocument()
    const first: ChatMessage = {
      id: 'm3',
      role: 'user',
      seq: 3,
      content: 'three',
      createdAt: '2026-12-19T00:00:00.000Z',
    }
    const second: ChatMessage = {
      id: 'm4',
      role: 'assistant',
      seq: 4,
      content: 'four',
      createdAt: '2026-12-19T00:00:00.000Z',
    }

    h.api.get.mockResolvedValueOnce(
      sessionState('s1', { streaming: true, revision: 1, messages: [first, second] }),
    )
    const chat = createChatSession()
    await chat.open('s1')
    expect(h.api.get).toHaveBeenLastCalledWith('s1')

    h.api.get.mockResolvedValueOnce(
      sessionState('s1', { streaming: false, revision: 2, messages: [first, second] }),
    )
    await vi.advanceTimersByTimeAsync(20_000)
    expect(h.api.get).toHaveBeenLastCalledWith('s1', 3)

    h.api.get.mockResolvedValueOnce(
      sessionState('s1', { streaming: false, revision: 3, messages: [first, second] }),
    )
    await chat.revalidate('s1')
    expect(h.api.get).toHaveBeenLastCalledWith('s1', 3)
    chat.release()
  })

  it('restores the box, model and draft flag when a send fails', async () => {
    vi.useFakeTimers()
    stubDocument()
    const chat = createChatSession()
    await chat.open('draft')
    await chat.setModel(model)
    chat.setComposer('retry me')
    h.api.start.mockRejectedValueOnce(new Error('offline'))

    expect(await chat.send('retry me')).toBeNull()
    expect(chat.draft.value).toBe(true)
    expect(chat.chat.value?.streaming).toBe(false)
    expect(chat.chat.value?.session.model).toEqual(model)
    expect(chat.composer.value).toBe('retry me')
    expect(chat.error.value).toContain('offline')
    chat.release()
  })

  it('queues prompts while streaming and steers on demand unless a thought stop is pending', async () => {
    stubDocument()
    h.api.get.mockResolvedValueOnce(sessionState('s1', { streaming: true }))

    const chat = createChatSession()
    await chat.open('s1')

    await chat.send('queued')
    expect(h.api.enqueue).toHaveBeenCalledWith('s1', 'queued', [], undefined, undefined, undefined)
    expect(h.api.steer).not.toHaveBeenCalled()

    await chat.send('urgent', '', { immediate: true })
    expect(h.api.steer).toHaveBeenCalledWith('s1', 'urgent', [], undefined, undefined, undefined)
    expect(chat.waitingForThought.value).toBe(false)

    await chat.abort('afterThinking')
    expect(chat.waitingForThought.value).toBe(true)

    await chat.send('still queued', '', { immediate: true })
    expect(h.api.enqueue).toHaveBeenLastCalledWith(
      's1',
      'still queued',
      [],
      undefined,
      undefined,
      undefined,
    )
    expect(h.api.steer).toHaveBeenCalledTimes(1)
    chat.release()
  })

  it('clears the edit on a successful resend and keeps it on a failure', async () => {
    stubDocument()
    const message = {
      id: 'm1',
      role: 'user',
      seq: 1,
      content: 'old prompt',
      createdAt: '2026-12-19T00:00:00.000Z',
    } as ChatMessage

    h.api.get.mockResolvedValueOnce(sessionState('s1', { messages: [message] }))

    const chat = createChatSession()
    await chat.open('s1')
    await chat.beginEdit(message)
    expect(chat.editing.value).toBe(true)
    expect(chat.composer.value).toBe('old prompt')

    chat.setComposer('edited prompt')
    h.api.editResend.mockRejectedValueOnce(new Error('blocked'))
    expect(await chat.send('edited prompt')).toBeNull()
    expect(chat.editing.value).toBe(true)
    expect(chat.composer.value).toBe('edited prompt')
    expect(chat.error.value).toContain('blocked')

    h.api.editResend.mockResolvedValueOnce(sessionState('s1'))
    expect(await chat.send('edited prompt')).toBe('s1')
    expect(chat.editing.value).toBe(false)
    expect(chat.composer.value).toBe('')
    chat.release()
  })

  it('keeps the draft pictures when an edit is cancelled while its pictures are loading', async () => {
    stubDocument()
    const read = deferred<{ data: string; mimeType: string } | undefined>()
    const message = {
      id: 'm1',
      role: 'user',
      seq: 1,
      content: 'look at this',
      createdAt: '2026-12-19T00:00:00.000Z',
      parts: [{ id: 'p1', type: 'image', mimeType: 'image/png' }],
    } as ChatMessage

    h.ensureImage.mockReturnValueOnce(read.promise)
    h.api.get.mockResolvedValueOnce(sessionState('s1', { messages: [message] }))

    const chat = createChatSession()
    await chat.open('s1')
    chat.setComposer('draft text')
    chat.addAttachments([{ mimeType: 'image/png', data: 'ZHJhZnQ=' }])
    await chat.beginEdit(message)
    expect(chat.editing.value).toBe(true)

    chat.cancelEdit()
    expect(chat.editing.value).toBe(false)
    expect(chat.composer.value).toBe('draft text')

    read.resolve({ data: 'bWVzc2FnZQ==', mimeType: 'image/png' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(chat.attachments.value).toEqual([expect.objectContaining({ data: 'ZHJhZnQ=' })])
    chat.release()
  })

  it('waits for the edited message pictures before resending', async () => {
    stubDocument()
    const read = deferred<{ data: string; mimeType: string } | undefined>()
    const message = {
      id: 'm1',
      role: 'user',
      seq: 1,
      content: 'look at this',
      createdAt: '2026-12-19T00:00:00.000Z',
      parts: [{ id: 'p1', type: 'image', mimeType: 'image/png' }],
    } as ChatMessage

    h.ensureImage.mockReturnValueOnce(read.promise)
    h.api.get.mockResolvedValueOnce(sessionState('s1', { messages: [message] }))
    h.api.editResend.mockResolvedValueOnce(sessionState('s1'))

    const chat = createChatSession()
    await chat.open('s1')
    await chat.beginEdit(message)
    chat.setComposer('edited')

    const sending = chat.send('edited')
    await Promise.resolve()
    expect(h.api.editResend).not.toHaveBeenCalled()

    read.resolve({ data: 'bWVzc2FnZQ==', mimeType: 'image/png' })
    expect(await sending).toBe('s1')
    expect(h.api.editResend).toHaveBeenCalledWith(
      's1',
      'm1',
      'edited',
      [{ mimeType: 'image/png', data: 'bWVzc2FnZQ==' }],
      undefined,
      undefined,
      undefined,
    )
    expect(chat.editing.value).toBe(false)
    chat.release()
  })
})

describe('stall watchdog', () => {
  it('re-reads a silent run and ignores an older snapshot', async () => {
    vi.useFakeTimers()
    stubDocument()
    h.api.get.mockResolvedValueOnce(sessionState('s1', { streaming: true, revision: 2 }))

    const chat = createChatSession()
    await chat.open('s1')

    h.api.get.mockResolvedValueOnce(sessionState('s1', { streaming: true, revision: 1 }))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(chat.chat.value?.revision).toBe(2)

    h.api.get.mockResolvedValueOnce(sessionState('s1', { streaming: true, revision: 3 }))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(chat.chat.value?.revision).toBe(3)
    chat.release()
  })

  it('skips the stall read while a run waits on the user', async () => {
    vi.useFakeTimers()
    stubDocument()
    const paused: ChatSessionState = {
      ...sessionState('s1', { streaming: true, revision: 2 }),
      pause: { requestId: 'r1', reason: 'calls', used: 1, limit: 1, extensionsLeft: 2 },
    }

    h.api.get.mockResolvedValueOnce(paused)

    const chat = createChatSession()
    await chat.open('s1')
    expect(h.api.get).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(20_000)
    expect(h.api.get).toHaveBeenCalledTimes(1)

    chat.handleEvent({
      type: 'run',
      sessionId: 's1',
      revision: 3,
      run: { streaming: true, compacting: false, queue: [], parts: [], pause: undefined },
    })
    expect(chat.pause.value).toBeUndefined()

    h.api.get.mockResolvedValueOnce(sessionState('s1', { streaming: true, revision: 4 }))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(h.api.get).toHaveBeenCalledTimes(2)
    expect(chat.chat.value?.revision).toBe(4)
    chat.release()
  })
})

describe('draft workspace switch', () => {
  it('opens the target draft when it has content and clears the empty current draft', async () => {
    stubDocument()
    h.settings.value.draftIds = { workspace: 'draft', other: 'target-draft' }
    h.api.draft.mockImplementation(async (id: string) =>
      id === 'target-draft' ? { agentId: null, html: '<p>keep</p>' } : { agentId: null, html: '' },
    )

    const chat = createChatSession()
    await chat.open('draft')
    h.api.saveDraft.mockClear()

    expect(await chat.switchDraftWorkspace('other')).toEqual({ openId: 'target-draft' })
    expect(chat.switching.value).toBe(false)
    expect(h.api.saveDraft).toHaveBeenCalledWith('draft', '', 'workspace', null, null)
    expect(h.settings.value.draftIds).toEqual({ other: 'target-draft' })
    chat.release()
  })

  it('holds the switch lock while reading the target and moves the draft once released', async () => {
    stubDocument()
    h.settings.value.draftIds = { workspace: 'draft', other: 'target-draft' }
    const read = deferred<{ agentId: null; html: string }>()

    h.api.draft.mockImplementation(async (id: string) =>
      id === 'target-draft' ? read.promise : { agentId: null, html: '' },
    )

    const chat = createChatSession()
    await chat.open('draft')
    await chat.setModel(model)
    chat.setComposer('mine', '<p>mine</p>')

    const switching = chat.switchDraftWorkspace('other')
    expect(chat.switching.value).toBe(true)
    expect(await chat.send('blocked')).toBeNull()
    expect(h.api.start).not.toHaveBeenCalled()
    expect(h.api.send).not.toHaveBeenCalled()

    read.resolve({ agentId: null, html: '' })
    expect(await switching).toEqual({})
    expect(chat.switching.value).toBe(false)
    expect(h.settings.value.draftIds).toEqual({ other: 'draft' })
    expect(chat.chat.value?.session.containerId).toBe('other')
    expect(h.api.saveDraft).toHaveBeenCalledWith('target-draft', '', 'other', null, null)
    chat.release()
  })

  it('keeps the workspace when the target draft cannot be read', async () => {
    stubDocument()
    h.settings.value.draftIds = { workspace: 'draft', other: 'target-draft' }
    h.api.draft.mockImplementation(async (id: string) => {
      if (id === 'target-draft') {
        throw new Error('read failed')
      }

      return { agentId: null, html: '' }
    })

    const chat = createChatSession()
    await chat.open('draft')

    expect(await chat.switchDraftWorkspace('other')).toEqual({})
    expect(chat.switching.value).toBe(false)
    expect(h.requestError.value).toContain('read failed')
    expect(chat.chat.value?.session.containerId).toBe('workspace')
    expect(h.settings.value.draftIds).toEqual({ workspace: 'draft', other: 'target-draft' })
    chat.release()
  })

  it('abandons the switch when a run starts during the target read', async () => {
    stubDocument()
    h.settings.value.draftIds = { workspace: 'draft', other: 'target-draft' }
    const read = deferred<{ agentId: null; html: string }>()

    h.api.draft.mockImplementation(async (id: string) =>
      id === 'target-draft' ? read.promise : { agentId: null, html: '' },
    )

    const chat = createChatSession()
    await chat.open('draft')
    chat.setComposer('mine')

    const switching = chat.switchDraftWorkspace('other')

    chat.handleEvent({
      type: 'run',
      sessionId: 'draft',
      revision: 1,
      run: { streaming: true, compacting: false, queue: [], parts: [] },
    })

    read.resolve({ agentId: null, html: '' })
    expect(await switching).toEqual({})
    expect(chat.switching.value).toBe(false)
    expect(chat.chat.value?.session.containerId).toBe('workspace')
    expect(h.settings.value.draftIds).toEqual({ workspace: 'draft', other: 'target-draft' })
    chat.release()
  })
})

describe('secondary instance', () => {
  it('leaves the window’s current conversation and active report to the primary page', async () => {
    stubDocument()
    h.api.get.mockImplementation(async (id: string) => sessionState(id))

    const page = createChatSession()
    await page.open('parent')
    expect(h.api.setActive).toHaveBeenLastCalledWith('parent')

    h.api.setActive.mockClear()

    const panel = createChatSession({ primary: false })
    await panel.open('child')

    expect(panel.chat.value?.session.id).toBe('child')
    expect(useCurrentChatSession().value).toBe(page)
    expect(h.api.setActive).not.toHaveBeenCalled()

    panel.release()
    expect(h.api.setActive).not.toHaveBeenCalled()
    expect(useCurrentChatSession().value).toBe(page)

    page.release()
  })
})
