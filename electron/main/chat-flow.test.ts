import type { ChatSessionState } from '../../shared/chat/chat.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

type ToolOutcome = { content: { type: 'text'; text: string }[] }

type HookOutcomeLike = {
  results: unknown[]
  additionalContext: string[]
  notices: unknown[]
  blockReason?: string
  stop?: boolean
}

const h = vi.hoisted(() => {
  type Handler = (event: unknown, ...args: unknown[]) => unknown
  type Script = (options: { signal: AbortSignal }) => unknown
  const handlers = new Map<string, Handler>()

  return {
    handlers,
    home: '',
    /** The session the fake ask_user tool parks its question on. */
    sessionId: '11111111-1111-4111-8111-111111111118',
    scripts: [] as Script[],
    signals: [] as AbortSignal[],
    executed: [] as string[],
    slowRun: null as ((signal?: AbortSignal) => Promise<ToolOutcome>) | null,
    limits: { limitsEnabled: false, maxRounds: 100, maxCalls: 100, maxExtensions: 0 },
    openTurn: null as (() => never) | null,
    dispatch: (async () => ({
      results: [],
      additionalContext: [],
      notices: [],
    })) as (event: string, payload?: unknown, ctx?: unknown) => Promise<HookOutcomeLike>,
    model: {
      id: 'm',
      name: 'M',
      provider: 'test',
      contextWindow: 128_000,
      maxTokens: 8_192,
    },
    ipcMain: {
      handle: (channel: string, handler: Handler) => {
        handlers.set(channel, handler)
      },
      on: (channel: string, handler: Handler) => {
        handlers.set(channel, handler)
      },
    },
  }
})

vi.mock('electron', () => {
  const noop = () => undefined

  return {
    ipcMain: h.ipcMain,
    app: {
      getPath: () => h.home,
      getName: () => 'pilot',
      getAppPath: () => h.home,
      on: noop,
      whenReady: async () => undefined,
    },
    BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
    },
    shell: { openPath: async () => '' },
    clipboard: { writeImage: noop },
    session: { defaultSession: { on: noop } },
    nativeTheme: {},
    nativeImage: {},
    webContents: {},
    net: {},
    protocol: {},
    safeStorage: {},
    ClipboardItem: class {},
  }
})

vi.mock('../../shared/providers/model-runtime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/providers/model-runtime.js')>()

  return {
    ...actual,
    preferredThinkingRequest: (model: unknown) => ({ model }),
    createModelRuntime: () => ({
      getModel: (providerId: string, modelId: string) =>
        providerId === 'test' && modelId === 'm' ? h.model : undefined,
      streamSimple: (_model: unknown, _context: unknown, options: { signal: AbortSignal }) => {
        const script = h.scripts.shift()

        h.signals.push(options.signal)

        return script
          ? script(options)
          : {
              async *[Symbol.asyncIterator]() {
                yield { type: 'done', message: replyMessage('default') }
              },
              result: async () => replyMessage('default'),
            }
      },
    }),
  }
})

vi.mock('./tools/index.js', () => {
  const askTool = {
    name: 'ask_user',
    description: '',
    parameters: {},
    execute: async (_callId: string, args: unknown, signal?: AbortSignal) => {
      const { askUser } = await import('./chat-questions.js')
      const questions = (
        args as { questions: { header: string; question: string }[] }
      ).questions.map((question) => ({
        header: question.header,
        question: question.question,
        multiSelect: false,
        allowFreeformInput: true,
        options: [],
      }))
      const answers = await askUser(h.sessionId, questions, signal, () => undefined)

      return { content: [{ type: 'text', text: JSON.stringify(answers) }] }
    },
  }
  const bashTool = {
    name: 'bash',
    description: '',
    parameters: {},
    execute: async () => {
      h.executed.push('bash')

      return { content: [{ type: 'text', text: 'bash ok' }] }
    },
  }
  const slowTool = {
    name: 'slow',
    description: '',
    parameters: {},
    execute: async (_callId: string, _args: unknown, signal?: AbortSignal) => {
      h.executed.push('slow')

      return h.slowRun
        ? h.slowRun(signal)
        : ({ content: [{ type: 'text', text: 'slow ok' }] } as ToolOutcome)
    },
  }
  const resolveTools = () => {
    const available = new Map<string, unknown>([
      ['ask_user', askTool],
      ['bash', bashTool],
      ['slow', slowTool],
    ])

    return {
      tools: [],
      deferred: [],
      guidelines: [],
      names: [...available.keys()],
      available,
      disabled: new Set<string>(),
    }
  }

  return {
    resolveTools,
    toolLimits: () => ({ ...h.limits }),
    agentToolSnapshot: () => ({ modes: {}, allow: [] }),
    declaredTools: resolveTools,
  }
})

vi.mock('./system-prompt.js', () => ({
  buildSystemPrompt: async () => 'system prompt',
  isPromptCurrent: () => true,
  promptStampOf: () => 'stamp',
  readCustomPrompt: () => undefined,
  readPromptBlocks: () => [],
}))

vi.mock('./skills.js', () => ({
  skillsHint: async () => '',
  estimateSkillsTokens: async () => 0,
}))

vi.mock('./instructions.js', () => ({
  instructionFiles: async () => [],
  forgetInstructionAnnouncements: () => undefined,
}))

vi.mock('./mcp/manager.js', () => ({
  whenMcpReady: () => Promise.resolve(),
}))

vi.mock('./hooks/dispatch.js', () => ({
  dispatch: (...args: [string, unknown, unknown]) => h.dispatch(...args),
}))

vi.mock('./checkpoints.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./checkpoints.js')>()

  return {
    ...actual,
    openTurn: (...args: Parameters<typeof actual.openTurn>) =>
      h.openTurn ? h.openTurn() : actual.openTurn(...args),
  }
})

vi.mock('./hooks/emit.js', () => ({ emitHookEvent: vi.fn() }))
vi.mock('./hooks/frontmatter.js', () => ({ registerFrontmatterHooks: async () => undefined }))

vi.mock('./provider-fetch.js', () => ({
  lastProviderFailure: () => undefined,
  providerFetch: (...args: Parameters<typeof fetch>) => fetch(...args),
  watchProviderAttempts: () => undefined,
}))

vi.mock('./chat-title.js', () => ({
  isThinTitlePrompt: () => true,
  cleanTitle: (value: unknown) => String(value ?? ''),
  suggestChatTitle: async () => '',
}))

vi.mock('./chat-suggestions.js', () => ({ suggestReplies: async () => [] }))
vi.mock('./agents.js', () => ({ agentFor: async () => null }))

const replyMessage = (text: string, tools?: unknown[]) => ({
  role: 'assistant',
  content: [...(tools ?? []), ...(text ? [{ type: 'text', text }] : [])],
  usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 },
  stopReason: tools?.length ? 'toolUse' : 'stop',
  timestamp: Date.now(),
})

const textStream = (text: string) => () => ({
  async *[Symbol.asyncIterator]() {
    yield { type: 'text_delta', delta: text }
    yield { type: 'done', message: replyMessage(text) }
  },
  result: async () => replyMessage(text),
})

/** A reply whose reported usage describes a large prompt, so compaction sees a filled context. */
const textStreamWithUsage = (text: string, inputTokens: number) => () => {
  const message = {
    ...replyMessage(text),
    usage: {
      input: inputTokens,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: inputTokens + 5,
    },
  }

  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'text_delta', delta: text }
      yield { type: 'done', message }
    },
    result: async () => message,
  }
}

const toolScript = (toolCall: { id: string; name: string; arguments: unknown }) => () => ({
  async *[Symbol.asyncIterator]() {
    yield { type: 'toolcall_end', toolCall }
    yield { type: 'done', message: replyMessage('', [toolCall]) }
  },
  result: async () => replyMessage('', [toolCall]),
})

const waitFor = async (check: () => boolean | Promise<boolean>, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs

  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error('condition not reached in time')
    }

    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

const home = mkdtempSync(join(tmpdir(), 'pilot-chat-flow-'))
h.home = home

const { setDataDirForTest } = await import('../../shared/storage/json-file.js')
setDataDirForTest(home)

const { defaultChatContainerId } = await import('../../shared/chat/chat.js')
const { closeChatDatabase } = await import('../../shared/chat/chat-db.js')
const { saveModelProvider, deleteModelProvider, setModelProviderDisabled } =
  await import('../../shared/providers/model-providers.js')
const { isBusy } = await import('./chat-runtime.js')
const { registerChatSessions } = await import('./chat-sessions.js')

const provider = {
  id: 'test',
  name: 'Test',
  baseUrl: 'http://localhost',
  protocol: 'openai-completions' as const,
  auth: 'none' as const,
  models: [{ id: 'm', name: 'M', contextWindow: 128_000, maxTokens: 8_192 }],
}

registerChatSessions()
saveModelProvider(provider)

const invoke = async (channel: string, ...args: unknown[]) => {
  const handler = h.handlers.get(channel)

  if (!handler) {
    throw new Error(`no handler for ${channel}`)
  }

  return await handler({ sender: { id: 1 } }, ...args)
}

const stateOf = async (id: string) => (await invoke('chat:get', id)) as ChatSessionState | null

let sessionSeq = 0
const nextSessionId = () => {
  sessionSeq += 1

  return `11111111-1111-4111-8111-${String(sessionSeq).padStart(12, '0')}`
}

const startSession = (id: string, text: string) =>
  invoke(
    'chat:start',
    id,
    defaultChatContainerId,
    null,
    { providerId: 'test', modelId: 'm' },
    'off',
    text,
    [],
    undefined,
  ) as Promise<ChatSessionState>

const seedCompactableSession = async () => {
  h.model.contextWindow = 12_000
  h.model.maxTokens = 100
  const id = nextSessionId()

  h.scripts.push(textStream('first answer'))
  await startSession(id, 'first prompt')
  await waitFor(async () => {
    const state = await stateOf(id)

    return (
      !isBusy(id) &&
      state?.session.messages.length === 2 &&
      state.session.messages[1]?.content === 'first answer'
    )
  })

  h.scripts.push(textStreamWithUsage('short answer', 4000))
  await invoke('chat:send', id, 'follow up', [], undefined)
  await waitFor(async () => {
    const state = await stateOf(id)

    return (
      !isBusy(id) &&
      state?.session.messages.length === 4 &&
      state.session.messages.at(-1)?.content === 'short answer'
    )
  })

  return id
}

beforeEach(() => {
  h.scripts.length = 0
  h.signals.length = 0
  h.executed.length = 0
  h.slowRun = null
  h.limits = { limitsEnabled: false, maxRounds: 100, maxCalls: 100, maxExtensions: 0 }
  h.openTurn = null
  h.model.contextWindow = 128_000
  h.model.maxTokens = 8_192
  h.dispatch = async () => ({ results: [], additionalContext: [], notices: [] })
})

afterEach(() => {
  vi.useRealTimers()
})

afterAll(() => {
  deleteModelProvider(provider.id)
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

describe('chat run flow', () => {
  it('queues a prompt sent during a run and sends it after the run settles', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    h.scripts.push((options) => ({
      async *[Symbol.asyncIterator]() {
        started = true
        yield { type: 'text_delta', delta: 'first answer' }
        await gate.promise
        yield { type: 'done', message: replyMessage('first answer') }
      },
      result: async () => replyMessage('first answer'),
    }))
    h.scripts.push(textStream('second answer'))

    const opening = await startSession(id, 'first prompt')

    expect(opening.streaming).toBe(true)
    await waitFor(() => started)

    await invoke('chat:enqueue', id, 'second prompt', [], undefined)

    const queued = await stateOf(id)

    expect(queued?.streaming).toBe(true)
    expect(queued?.queue.map((prompt) => prompt.text)).toEqual(['second prompt'])

    gate.resolve()

    await waitFor(async () => !isBusy(id) && (await stateOf(id))?.queue.length === 0)
    await waitFor(async () => {
      const state = await stateOf(id)

      return (state?.session.messages.length ?? 0) === 4
    })

    const messages = (await stateOf(id))?.session.messages ?? []

    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ])
    expect(messages.map((message) => message.content)).toEqual([
      'first prompt',
      'first answer',
      'second prompt',
      'second answer',
    ])
  })

  it('waits for an open thought before stopping, then drains what the stop queued', async () => {
    const id = nextSessionId()
    const thought = deferred()
    const release = deferred()
    let started = false

    h.scripts.push((options) => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'thinking_start', contentIndex: 0 }
        started = true
        await thought.promise
        yield { type: 'thinking_end', content: '', contentIndex: 0, partial: { content: [] } }
        await release.promise
      },
      result: async () => ({
        ...replyMessage(''),
        stopReason: options.signal.aborted ? 'aborted' : 'stop',
      }),
    }))
    h.scripts.push(textStream('after stop'))

    await startSession(id, 'think first')
    await waitFor(() => started)

    await invoke('chat:enqueue', id, 'queued after stop', [], undefined)
    expect(await invoke('chat:abort', id, 'afterThinking')).toBe(true)

    const signal = h.signals[0]

    expect(signal.aborted).toBe(false)
    expect(isBusy(id)).toBe(true)

    thought.resolve()
    release.resolve()

    await waitFor(() => signal.aborted)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && (state?.session.messages.length ?? 0) === 4
    })

    const messages = (await stateOf(id))?.session.messages ?? []

    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ])
    expect(messages.at(-1)?.content).toBe('after stop')
  })

  it('parks a run on a question and resumes it when the answer arrives', async () => {
    const id = nextSessionId()
    h.sessionId = id

    const toolCall = {
      type: 'toolCall',
      id: 'call-ask',
      name: 'ask_user',
      arguments: { questions: [{ header: 'pick', question: 'Which one?' }] },
    }

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'toolcall_end', toolCall }
        yield { type: 'done', message: replyMessage('', [toolCall]) }
      },
      result: async () => replyMessage('', [toolCall]),
    }))
    h.scripts.push(textStream('got the answer'))

    await startSession(id, 'ask me')
    await waitFor(async () => Boolean((await stateOf(id))?.questionnaire))

    const paused = await stateOf(id)

    expect(paused?.streaming).toBe(true)
    expect(paused?.questionnaire?.questions[0]?.question).toBe('Which one?')

    const requestId = paused?.questionnaire?.requestId ?? ''
    const accepted = await invoke('chat:answerQuestion', requestId, {
      pick: { selected: ['this one'], freeText: null, skipped: false },
    })

    expect(accepted).toBe(true)

    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.some((m) => m.role === 'assistant'))
    })

    const done = await stateOf(id)

    expect(done?.questionnaire).toBeUndefined()
    expect(done?.session.messages.at(-1)?.content).toContain('got the answer')
  })

  it('puts an interjected prompt in front of the queue and stops the run for it', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    h.scripts.push((options) => {
      const aborted = new Promise<void>((resolve) => {
        options.signal.addEventListener('abort', () => resolve(), { once: true })
      })

      return {
        async *[Symbol.asyncIterator]() {
          started = true
          await Promise.race([gate.promise, aborted])
        },
        result: async () => ({
          ...replyMessage(''),
          stopReason: options.signal.aborted ? 'aborted' : 'stop',
        }),
      }
    })
    h.scripts.push(textStream('urgent answer'))
    h.scripts.push(textStream('second answer'))

    await startSession(id, 'first')
    await waitFor(() => started)

    await invoke('chat:enqueue', id, 'second', [], undefined)
    expect(await invoke('chat:interject', id, 'urgent', [], undefined)).toBe(true)

    await waitFor(async () => !isBusy(id) && (await stateOf(id))?.queue.length === 0)
    await waitFor(async () => (await stateOf(id))?.session.messages.length === 6)

    const messages = (await stateOf(id))?.session.messages ?? []

    expect(
      messages.filter((message) => message.role === 'user').map((message) => message.content),
    ).toEqual(['first', 'urgent', 'second'])
    expect(messages.at(-1)?.content).toBe('second answer')
  })

  it('puts a queued prompt back and shows why when it cannot start', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        started = true
        await gate.promise
        yield { type: 'done', message: replyMessage('first answer') }
      },
      result: async () => replyMessage('first answer'),
    }))

    try {
      await startSession(id, 'first prompt')
      await waitFor(() => started)

      await invoke('chat:enqueue', id, 'second prompt', [], undefined)
      // The run is under way; its drain re-checks the provider before starting the queued prompt
      setModelProviderDisabled(provider, true)
      gate.resolve()

      await waitFor(async () => (await stateOf(id))?.error !== undefined)
      await waitFor(() => !isBusy(id))

      const failed = await stateOf(id)

      expect(failed?.error).toContain('chat.providerDisabled')
      expect(failed?.queue.map((prompt) => prompt.text)).toEqual(['second prompt'])
      expect(failed?.session.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    } finally {
      setModelProviderDisabled(provider, false)
    }
  })

  it('pauses on the approval card and runs the tool once approved', async () => {
    const id = nextSessionId()
    const toolCall = { id: 'call-bash', name: 'bash', arguments: { command: 'echo hi' } }

    h.scripts.push(toolScript(toolCall))
    h.scripts.push(textStream('approved and ran'))

    await startSession(id, 'bash please')
    await waitFor(async () => Boolean((await stateOf(id))?.approval))

    const paused = await stateOf(id)

    expect(paused?.streaming).toBe(true)
    expect(paused?.approval?.tool).toBe('bash')
    expect(h.executed).toEqual([])

    const requestId = paused?.approval?.requestId ?? ''
    expect(await invoke('chat:answerApproval', requestId, 'approved', false)).toBe(true)

    await waitFor(
      async () =>
        !isBusy(id) &&
        Boolean((await stateOf(id))?.session.messages.some((m) => m.role === 'assistant')),
    )

    const done = await stateOf(id)

    expect(done?.approval).toBeUndefined()
    expect(h.executed).toEqual(['bash'])
    expect(done?.session.messages.at(-1)?.content).toContain('approved and ran')
  })

  it('pauses on the tool budget and continues the turn when the user extends it', async () => {
    const id = nextSessionId()
    h.limits = { limitsEnabled: true, maxRounds: 1, maxCalls: 1, maxExtensions: 1 }
    h.scripts.push(toolScript({ id: 'call-budget', name: 'slow', arguments: {} }))
    h.scripts.push(textStream('after extension'))

    await startSession(id, 'use budget')
    await waitFor(async () => Boolean((await stateOf(id))?.pause))

    const paused = await stateOf(id)

    expect(paused?.pause).toMatchObject({ reason: 'calls', used: 1, limit: 1, extensionsLeft: 1 })
    expect(await invoke('chat:answerLimit', paused?.pause?.requestId ?? '', 'continue')).toBe(true)

    await waitFor(
      async () =>
        !isBusy(id) &&
        Boolean((await stateOf(id))?.session.messages.some((m) => m.role === 'assistant')),
    )

    const done = await stateOf(id)

    expect(done?.pause).toBeUndefined()
    expect(done?.session.messages.at(-1)?.content).toContain('after extension')
  })

  it('turns the budget off for this turn when the user answers unlimited', async () => {
    const id = nextSessionId()
    h.limits = { limitsEnabled: true, maxRounds: 1, maxCalls: 1, maxExtensions: 1 }
    h.scripts.push(toolScript({ id: 'call-unlimited', name: 'slow', arguments: {} }))
    h.scripts.push(textStream('ran unlimited'))

    await startSession(id, 'use it freely')
    await waitFor(async () => Boolean((await stateOf(id))?.pause))

    const paused = await stateOf(id)

    expect(await invoke('chat:answerLimit', paused?.pause?.requestId ?? '', 'unlimited')).toBe(true)

    await waitFor(
      async () =>
        !isBusy(id) &&
        Boolean((await stateOf(id))?.session.messages.some((m) => m.role === 'assistant')),
    )

    const done = await stateOf(id)

    expect(done?.pause).toBeUndefined()
    expect(done?.session.messages.at(-1)?.content).toContain('ran unlimited')
  })

  it('ends the turn without an error when the user stops at the budget pause', async () => {
    const id = nextSessionId()
    h.limits = { limitsEnabled: true, maxRounds: 1, maxCalls: 1, maxExtensions: 1 }
    h.scripts.push(toolScript({ id: 'call-stop-budget', name: 'slow', arguments: {} }))

    await startSession(id, 'stop at budget')
    await waitFor(async () => Boolean((await stateOf(id))?.pause))

    const paused = await stateOf(id)

    expect(await invoke('chat:answerLimit', paused?.pause?.requestId ?? '', 'stop')).toBe(true)
    await waitFor(() => !isBusy(id))

    const done = await stateOf(id)

    expect(done?.pause).toBeUndefined()
    expect(done?.streaming).toBe(false)
    expect(done?.error).toBeUndefined()
    // No second model request was made after the budget answer ended the turn
    expect(h.signals).toHaveLength(1)
  })

  for (const mode of ['now', 'afterThinking'] as const) {
    it(`aborts a tool that is running when the user stops with "${mode}"`, async () => {
      const id = nextSessionId()
      const started = deferred()

      h.slowRun = (signal) =>
        new Promise((resolve) => {
          started.resolve()

          const finish = () => resolve({ content: [{ type: 'text', text: 'slow done' }] })

          if (signal?.aborted) {
            finish()
          } else {
            signal?.addEventListener('abort', finish, { once: true })
          }
        })
      h.scripts.push(toolScript({ id: 'call-slow', name: 'slow', arguments: {} }))

      await startSession(id, 'slow work')
      await started.promise
      expect(await invoke('chat:abort', id, mode)).toBe(true)
      await waitFor(() => !isBusy(id))

      const done = await stateOf(id)
      const toolPart = done?.session.messages
        .at(-1)
        ?.parts?.find((part) => part.type === 'tool' && part.name === 'slow')

      expect(done?.error).toBeUndefined()
      expect(toolPart).toMatchObject({
        type: 'tool',
        output: expect.stringContaining('aborted before the tool returned a result'),
      })
    })
  }

  it('stops the turn when the PostToolBatch hook blocks the batch', async () => {
    const id = nextSessionId()

    h.dispatch = async (event: string) =>
      event === 'PostToolBatch'
        ? {
            results: [],
            additionalContext: [],
            notices: [],
            blockReason: 'batch blocked',
          }
        : { results: [], additionalContext: [], notices: [] }
    h.scripts.push(toolScript({ id: 'call-batch', name: 'slow', arguments: {} }))

    await startSession(id, 'hook stop')
    await waitFor(() => !isBusy(id))
    await waitFor(async () => (await stateOf(id))?.session.messages.length === 2)

    const done = await stateOf(id)
    const notice = done?.session.messages.at(-1)?.parts?.find((part) => part.type === 'notice')

    expect(done?.streaming).toBe(false)
    expect(done?.error).toBeUndefined()
    expect(notice).toMatchObject({ code: 'hookMessage', message: 'batch blocked' })
    expect(h.executed).toEqual(['slow'])
  })

  it('takes a queued prompt back into the box with its content and removes another', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        started = true
        await gate.promise
        yield { type: 'done', message: replyMessage('done') }
      },
      result: async () => replyMessage('done'),
    }))

    await startSession(id, 'seed')
    await waitFor(() => started)

    await invoke('chat:enqueue', id, 'one', [], undefined)
    await invoke('chat:enqueue', id, 'two', [], undefined)

    const queued = await stateOf(id)
    const [first, second] = queued?.queue ?? []

    expect(queued?.queue.map((prompt) => prompt.text)).toEqual(['one', 'two'])
    expect(await invoke('chat:takeQueued', id, first.id)).toEqual({
      text: 'one',
      images: [],
    })
    expect((await stateOf(id))?.queue.map((prompt) => prompt.text)).toEqual(['two'])

    await invoke('chat:removeQueued', id, second.id)
    expect((await stateOf(id))?.queue).toEqual([])

    gate.resolve()
    await waitFor(() => !isBusy(id))
  })

  it('sends a queued prompt now by promoting it and stopping the current run', async () => {
    const id = nextSessionId()
    let started = false

    h.scripts.push((options) => {
      const aborted = new Promise<void>((resolve) => {
        options.signal.addEventListener('abort', () => resolve(), { once: true })
      })

      return {
        async *[Symbol.asyncIterator]() {
          started = true
          await aborted
        },
        result: async () => ({
          ...replyMessage(''),
          stopReason: options.signal.aborted ? 'aborted' : 'stop',
        }),
      }
    })
    h.scripts.push(textStream('second answer'))
    h.scripts.push(textStream('first answer'))

    await startSession(id, 'seed')
    await waitFor(() => started)

    await invoke('chat:enqueue', id, 'first', [], undefined)
    await invoke('chat:enqueue', id, 'second', [], undefined)

    const queued = (await stateOf(id))?.queue ?? []

    expect(queued.map((prompt) => prompt.text)).toEqual(['first', 'second'])
    expect(await invoke('chat:sendQueuedNow', id, queued[1].id)).toBe(true)

    await waitFor(async () => !isBusy(id) && (await stateOf(id))?.session.messages.length === 6)

    const done = await stateOf(id)
    const users = (done?.session.messages ?? [])
      .filter((message) => message.role === 'user')
      .map((message) => message.content)

    expect(users).toEqual(['seed', 'second', 'first'])
    expect(done?.session.messages.at(-1)?.content).toBe('first answer')
  })

  it('stops a run waiting on the user when the user aborts', async () => {
    const id = nextSessionId()
    h.sessionId = id
    const toolCall = {
      id: 'call-ask-abort',
      name: 'ask_user',
      arguments: { questions: [{ header: 'Pick', question: 'Which one?' }] },
    }

    h.scripts.push(toolScript(toolCall))

    await startSession(id, 'wait for me')
    await waitFor(async () => Boolean((await stateOf(id))?.questionnaire))

    expect(await invoke('chat:abort', id, 'now')).toBe(true)
    await waitFor(() => !isBusy(id))

    const done = await stateOf(id)
    const toolPart = done?.session.messages
      .at(-1)
      ?.parts?.find((part) => part.type === 'tool' && part.name === 'ask_user')

    expect(done?.questionnaire).toBeUndefined()
    expect(done?.streaming).toBe(false)
    expect(done?.error).toBeUndefined()
    expect(toolPart).toMatchObject({
      type: 'tool',
      output: expect.stringContaining('aborted before the tool returned a result'),
    })
  })

  it('regenerates the last reply and switches between its variants', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('first answer'))
    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.some((m) => m.role === 'assistant'))
    })

    h.scripts.push(textStream('second answer'))
    await invoke('chat:regenerate', id)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'second answer'
    })

    const regenerated = (await stateOf(id))?.session.messages.at(-1)

    expect(regenerated).toMatchObject({
      content: 'second answer',
      variantIndex: 1,
      variantCount: 2,
    })

    await invoke('chat:switchVariant', id, regenerated?.id ?? '', -1)
    expect((await stateOf(id))?.session.messages.at(-1)).toMatchObject({
      content: 'first answer',
      variantIndex: 0,
      variantCount: 2,
    })
  })

  it('continues the last reply onto the same message', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('first answer'))
    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.some((m) => m.role === 'assistant'))
    })

    h.scripts.push(textStream(' continued'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)
      const last = state?.session.messages.at(-1)

      return !isBusy(id) && Boolean(last?.content.includes('continued'))
    })

    const messages = (await stateOf(id))?.session.messages ?? []

    expect(messages).toHaveLength(2)
    expect(messages.at(-1)?.content).toBe('first answer continued')
  })

  it('edits the last prompt in place and resends it', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('first answer'))
    await startSession(id, 'first prompt')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.some((m) => m.role === 'assistant'))
    })

    const prompt = (await stateOf(id))?.session.messages.find((m) => m.role === 'user')

    h.scripts.push(textStream('edited answer'))
    await invoke('chat:editResend', id, prompt?.id ?? '', 'better prompt', [], undefined)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'edited answer'
    })

    const messages = (await stateOf(id))?.session.messages ?? []

    expect(messages).toHaveLength(2)
    expect(messages[0]?.content).toBe('better prompt')
    expect(messages.at(-1)).toMatchObject({
      content: 'edited answer',
      variantIndex: 0,
      variantCount: 1,
    })
  })

  it('stores a provider failure on the reply and reports StopFailure', async () => {
    const id = nextSessionId()
    const failure = {
      role: 'assistant',
      content: [],
      usage: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 10 },
      stopReason: 'error',
      errorMessage: 'rate limited',
      timestamp: Date.now(),
    }

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'error', reason: 'error', error: failure }
      },
      result: async () => failure,
    }))

    const { emitHookEvent } = await import('./hooks/emit.js')
    const emitHook = emitHookEvent as unknown as ReturnType<typeof vi.fn>

    emitHook.mockClear()
    await startSession(id, 'fail me')
    await waitFor(async () => {
      const state = await stateOf(id)
      const last = state?.session.messages.at(-1)

      return !isBusy(id) && last?.role === 'assistant' && Boolean(last.error)
    })

    const state = await stateOf(id)

    expect(state?.session.messages.at(-1)).toMatchObject({
      role: 'assistant',
      error: 'rate limited',
    })
    expect(state?.streaming).toBe(false)
    expect(state?.error).toBeUndefined()
    expect(emitHook).toHaveBeenCalledWith(
      'StopFailure',
      expect.objectContaining({ message: 'rate limited' }),
      expect.anything(),
    )
  })

  it('reports a blocked manual compaction and releases the compaction claim', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('answer'))
    await startSession(id, 'first prompt')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.some((m) => m.role === 'assistant'))
    })

    const events: string[] = []

    h.dispatch = async (event) => {
      events.push(event)

      return event === 'PreCompact'
        ? { results: [], additionalContext: [], notices: [], blockReason: 'policy' }
        : { results: [], additionalContext: [], notices: [] }
    }

    await expect(invoke('chat:compact', id)).rejects.toMatchObject({
      code: 'hooks.compactBlocked',
      params: { reason: 'policy' },
    })
    expect(events).toContain('PreCompact')
    expect(isBusy(id)).toBe(false)
    expect((await stateOf(id))?.compacting).toBe(false)
  })

  it('settles a crashed open lease before starting the next prompt', async () => {
    const id = nextSessionId()
    const store = await import('../../shared/chat/chat-store.js')
    const oldRun = '22222222-2222-4222-8222-222222222201'
    const oldReply = '22222222-2222-4222-8222-222222222202'

    store.startSession({
      id,
      containerId: defaultChatContainerId,
      model: { providerId: 'test', modelId: 'm' },
      effort: 'off',
      prompt: 'before crash',
      runId: oldRun,
      owner: 'dead-owner',
      replyId: oldReply,
    })

    h.scripts.push(textStream('recovered answer'))
    await invoke('chat:send', id, 'after crash', [], undefined)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'recovered answer'
    })

    const messages = (await stateOf(id))?.session.messages ?? []

    expect(messages.find((message) => message.id === oldReply)).toMatchObject({
      role: 'assistant',
      interrupted: true,
    })
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: 'recovered answer' })
    expect(messages.some((m) => m.role === 'user' && m.content === 'before crash')).toBe(true)
    expect(messages.some((m) => m.role === 'user' && m.content === 'after crash')).toBe(true)
  })

  it('closes the run lease when executeRun fails outside its own guard', async () => {
    const id = nextSessionId()

    h.openTurn = () => {
      throw new Error('checkpoint init failed')
    }

    try {
      await startSession(id, 'boom')
      await waitFor(async () => {
        const state = await stateOf(id)

        return !isBusy(id) && Boolean(state?.error)
      })

      const state = await stateOf(id)

      expect(state?.error).toContain('checkpoint init failed')
      expect(state?.streaming).toBe(false)
      expect(state?.session.messages.at(-1)).toMatchObject({
        error: expect.stringContaining('checkpoint init failed'),
      })
    } finally {
      h.openTurn = null
    }
  })

  it('compacts a conversation through the manual IPC path', async () => {
    const id = await seedCompactableSession()

    h.scripts.push(textStream('summary of first turn'))
    expect(await invoke('chat:compact', id)).toBe('compacted')

    const state = await stateOf(id)

    expect(state?.compacting).toBe(false)
    expect(state?.session.compaction?.segments.at(-1)?.summary).toContain('summary of first turn')
    expect(isBusy(id)).toBe(false)
  })

  it('reports a failed manual compaction summary and keeps the compaction released', async () => {
    const id = await seedCompactableSession()
    const failure = {
      role: 'assistant',
      content: [],
      usage: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 10 },
      stopReason: 'error',
      errorMessage: 'rate limited',
      timestamp: Date.now(),
    }

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'error', reason: 'error', error: failure }
      },
      result: async () => failure,
    }))

    await expect(invoke('chat:compact', id)).rejects.toMatchObject({
      code: 'chat.compactionFailed',
    })

    const state = await stateOf(id)

    expect(state?.compacting).toBe(false)
    expect(state?.session.compaction).toBeUndefined()
    expect(isBusy(id)).toBe(false)
  })
})
