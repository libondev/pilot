import type { ChatSessionState } from '../../shared/chat/chat.js'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
    sentEvents: [] as { channel: string; payload: unknown }[],
    home: '',
    /** The session the fake ask_user tool parks its question on. */
    sessionId: '11111111-1111-4111-8111-111111111118',
    scripts: [] as Script[],
    scriptFor: null as
      | ((options: { signal: AbortSignal; sessionId?: string }, context?: unknown) => unknown)
      | null,
    signals: [] as AbortSignal[],
    contexts: [] as unknown[],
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
    promptUpdate: null as string | null,
    toolAdditions: [] as {
      name: string
      description: string
      parameters: Record<string, unknown>
    }[],
    extraTools: [] as {
      name: string
      description: string
      parameters: Record<string, unknown>
      execute: (...args: unknown[]) => Promise<unknown>
    }[],
    toolCalls: [] as { frozen?: readonly string[]; exclude: string[]; shared: boolean }[],
    promptDigests: {
      custom: 'c',
      agent: 'a',
      instructions: 'i',
      skills: 's',
      toolGuidelines: 't',
      deferredTools: 'd',
      unavailableTools: 'u',
      delegation: 'del',
      subagentContext: 'sub',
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
    BrowserWindow: {
      getAllWindows: () => [
        {
          isDestroyed: () => false,
          webContents: {
            send: (channel: string, payload: unknown) => {
              h.sentEvents.push({ channel, payload })
            },
          },
        },
      ],
      getFocusedWindow: () => null,
    },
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
      streamSimple: (
        _model: unknown,
        context: unknown,
        options: { signal: AbortSignal; sessionId?: string },
      ) => {
        const routed = h.scriptFor ? h.scriptFor(options, context) : undefined
        const script = routed !== undefined ? () => routed : h.scripts.shift()

        h.signals.push(options.signal)
        h.contexts.push(context)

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
  const buildAvailable = (host?: import('./tools/types.js').ToolHost) => {
    const available = new Map<string, unknown>([
      ['ask_user', askTool],
      ['bash', bashTool],
      ['slow', slowTool],
      ...h.extraTools.map((tool) => [tool.name, tool] as const),
    ])

    if (host?.subagents) {
      available.set('explore', {
        name: 'explore',
        description: '',
        parameters: {},
        execute: async (callId: string, args: unknown, signal?: AbortSignal) => {
          const { prompt, title, background } = args as {
            prompt: string
            title?: string
            background?: boolean
          }
          const result = await host.subagents!.spawn({
            agentId: 'explore',
            prompt,
            title,
            background,
            parentToolCallId: callId,
            signal,
          })

          return {
            content: [
              {
                type: 'text',
                text: background ? result.text : `Subagent ID: ${result.id}\n\n${result.text}`,
              },
            ],
            details: { subagentId: result.id, status: result.status, steps: result.steps },
          }
        },
      })
      available.set('subagent', {
        name: 'subagent',
        description: '',
        parameters: {},
        execute: async (_callId: string, args: unknown, signal?: AbortSignal) => {
          const { action, id, prompt } = args as {
            action: 'list' | 'read' | 'wait' | 'steer' | 'follow_up' | 'stop'
            id?: string
            prompt?: string
          }
          const sub = host.subagents!

          if (action === 'list') {
            return { content: [{ type: 'text', text: JSON.stringify(sub.list()) }] }
          }

          if (action === 'read' && id) {
            return { content: [{ type: 'text', text: JSON.stringify(sub.read(id)) }] }
          }

          if (action === 'steer' && id && prompt) {
            const steered = await sub.steer(id, prompt)
            return { content: [{ type: 'text', text: `steered:${steered}` }] }
          }

          if (action === 'follow_up' && id && prompt) {
            await sub.followUp(id, prompt)
            return { content: [{ type: 'text', text: 'queued' }] }
          }

          if (action === 'wait' && id) {
            return {
              content: [{ type: 'text', text: JSON.stringify(await sub.wait(id, { signal })) }],
            }
          }

          if (action === 'stop' && id) {
            return { content: [{ type: 'text', text: `stopped:${sub.stop(id)}` }] }
          }

          return { content: [{ type: 'text', text: 'invalid' }], isError: true }
        },
      })
      available.set('delegate', {
        name: 'delegate',
        description: '',
        parameters: {},
        execute: async (callId: string, args: unknown, signal?: AbortSignal) => {
          const { agent, prompt, title, background } = args as {
            agent: string
            prompt: string
            title?: string
            background?: boolean
          }
          const result = await host.subagents!.spawn({
            agentId: agent,
            prompt,
            title,
            background,
            parentToolCallId: callId,
            signal,
          })

          return {
            content: [{ type: 'text', text: result.text }],
            details: { subagentId: result.id, status: result.status, steps: result.steps },
          }
        },
      })
    }

    if (host?.shared) {
      available.set('shared_note', {
        name: 'shared_note',
        description: '',
        parameters: {},
        execute: async (_callId: string, args: unknown) => {
          const { action, name, content, expected_updated_at } = args as {
            action: 'list' | 'read' | 'write' | 'append' | 'delete'
            name?: string
            content?: string
            expected_updated_at?: string
          }
          const notes = host.shared!.notes

          if (action === 'list') {
            return { content: [{ type: 'text', text: JSON.stringify(notes.list()) }] }
          }

          if (action === 'read' && name) {
            const note = notes.read(name)
            return {
              content: [{ type: 'text', text: note ? note.content : 'missing' }],
              ...(note ? {} : { isError: true }),
            }
          }

          if (action === 'write' && name && content !== undefined) {
            const note = notes.write(name, content, expected_updated_at)
            return { content: [{ type: 'text', text: `saved:${note.name}` }] }
          }

          if (action === 'append' && name && content !== undefined) {
            const note = notes.append(name, content)
            return { content: [{ type: 'text', text: `appended:${note.name}` }] }
          }

          if (action === 'delete' && name) {
            return { content: [{ type: 'text', text: `deleted:${notes.delete(name)}` }] }
          }

          return { content: [{ type: 'text', text: 'invalid' }], isError: true }
        },
      })
      available.set('shared_task', {
        name: 'shared_task',
        description: '',
        parameters: {},
        execute: async (_callId: string, args: unknown) => {
          const { action } = args as { action: 'list' | 'create' | 'update' | 'delete' }
          const tasks = host.shared!.tasks

          if (action === 'list') {
            return { content: [{ type: 'text', text: JSON.stringify(tasks.list()) }] }
          }

          return { content: [{ type: 'text', text: 'ok' }] }
        },
      })
      available.set('shared_board', {
        name: 'shared_board',
        description: '',
        parameters: {},
        execute: async (_callId: string, args: unknown) => {
          const { action, from_seq, limit, kind, body } = args as {
            action: 'read' | 'post'
            from_seq?: number
            limit?: number
            kind?: 'update' | 'result' | 'error' | 'note'
            body?: string
          }
          const board = host.shared!.board

          if (action === 'read') {
            return {
              content: [{ type: 'text', text: JSON.stringify(board.list(from_seq, limit)) }],
            }
          }

          if (action === 'post' && body) {
            const outcome = await board.post(kind ?? 'update', body)
            return { content: [{ type: 'text', text: JSON.stringify(outcome) }] }
          }

          return { content: [{ type: 'text', text: 'invalid' }], isError: true }
        },
      })
    }

    return available
  }

  const resolveTools = (
    host: import('./tools/types.js').ToolHost,
    options: {
      frozen?: readonly string[]
      exclude?: readonly string[]
      onLoaded?: (tools: unknown[]) => void
    } = {},
  ) => {
    const all = buildAvailable(host)
    const excluded = new Set(options.exclude ?? [])

    for (const name of excluded) {
      all.delete(name)
    }

    h.toolCalls.push({
      ...(options.frozen ? { frozen: options.frozen } : {}),
      exclude: [...excluded],
      shared: Boolean(host?.shared),
    })

    const entries = [...all.entries()]
    const declared = options.frozen
      ? entries.filter(([name]) => options.frozen?.includes(name))
      : entries
    const added = options.frozen ? entries.filter(([name]) => !options.frozen?.includes(name)) : []
    const tools = declared.map(([, tool]) => tool) as { name: string }[]
    const additions = [
      ...(options.frozen ? added.map(([, tool]) => tool) : h.toolAdditions),
      ...(options.frozen ? h.toolAdditions : []),
    ]

    return {
      tools,
      additions,
      deferred: [],
      unavailable: [],
      guidelines: [],
      names: tools.map((tool) => tool.name),
      available: new Map([...declared, ...added]),
      disabled: new Set<string>(),
    }
  }

  return {
    resolveTools,
    toolLimits: () => ({ ...h.limits }),
    agentToolSnapshot: () => ({ modes: {}, allow: [] }),
    declaredTools: resolveTools,
    isToolReachable: () => true,
    toolModeOf: () => 'always',
    createToolsByNames: (host: import('./tools/types.js').ToolHost, names: readonly string[]) => {
      const all = buildAvailable(host)

      return names.flatMap((name) => {
        const tool = all.get(name)

        return tool ? [tool] : []
      })
    },
    toolReplayOf: () => 'unsafe',
  }
})

vi.mock('./system-prompt.js', () => ({
  buildSystemPrompt: () => 'system prompt',
  environmentHint: () => '',
  workspaceHint: () => '',
  instructionsHint: () => '',
  isPromptCurrent: () => true,
  promptStampOf: () => 'stamp',
  readCustomPrompt: () => undefined,
  readPromptBlocks: () => [],
  promptInputDigests: () => ({ ...h.promptDigests }),
  buildPromptUpdate: () => h.promptUpdate,
}))

vi.mock('./skills.js', () => ({
  skillsSnapshot: async () => ({ text: '', version: '' }),
}))

vi.mock('./instructions.js', () => ({
  instructionFiles: async () => [],
  instructionsSnapshot: async () => ({ files: [], fingerprint: 'empty' }),
  forgetInstructionAnnouncements: () => undefined,
}))

vi.mock('./mcp/manager.js', () => ({
  whenMcpReady: () => Promise.resolve(),
  whenMcpServerReady: () => Promise.resolve(),
  pendingMcpNamespaces: () => [],
  mcpToolsOfServer: () => [],
  snapshot: () => ({ servers: [], error: null }),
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
  cleanTitle: (value: unknown) => (typeof value === 'string' ? value : ''),
  suggestChatTitle: async () => ({ title: '', requests: [] }),
}))

vi.mock('./agents.js', () => {
  const mockAgents = [
    {
      id: 'explore',
      name: 'Explore',
      description: 'Read-only search agent',
      model: null,
      effort: 'low',
      prompt: 'Search files.',
      profile: {
        tools: { read: 'always' },
        skillScope: 'isolated',
        skillNames: [],
        instructionScope: 'inherit',
      },
      path: '/builtin/explore.md',
      source: 'builtin',
      workspace: null,
      writable: false,
    },
    {
      id: 'worker',
      name: 'Worker',
      description: 'Focused edit agent',
      model: null,
      effort: 'medium',
      prompt: 'Edit scoped files.',
      profile: {
        tools: { read: 'always', edit: 'always', write: 'always' },
        skillScope: 'isolated',
        skillNames: [],
        instructionScope: 'inherit',
      },
      path: '/builtin/worker.md',
      source: 'builtin',
      workspace: null,
      writable: false,
    },
    {
      id: 'writer',
      name: 'Writer',
      description: 'External docs writer',
      model: null,
      effort: 'medium',
      prompt: 'Write docs.',
      profile: {
        tools: { read: 'always' },
        skillScope: 'isolated',
        skillNames: [],
        instructionScope: 'inherit',
      },
      path: '/builtin/writer.md',
      source: 'builtin',
      workspace: null,
      writable: false,
    },
  ]

  return {
    agentFor: async (_roots: unknown, id: string) =>
      mockAgents.find((agent) => agent.id === id) ?? null,
    agentsForRoots: async () => mockAgents,
  }
})
vi.mock('./squads.js', () => ({
  squadFor: async (_roots: unknown, squadId: string) =>
    squadId === 'dev-team'
      ? {
          id: 'dev-team',
          name: 'Dev Team',
          description: 'Team',
          leaderId: null,
          members: [
            { agentId: 'explore', role: 'Search' },
            { agentId: 'worker', role: 'Edit' },
          ],
          peerCommunication: true,
          maxWakeups: 6,
          prompt: 'Share findings in shared_note.',
          path: '/builtin/dev-team.md',
          source: 'builtin',
          workspace: null,
          writable: false,
        }
      : null,
}))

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

/** What the stop button leaves on the last reply: the streamed words stay and the row is flagged stopped. */
const markLastReplyStopped = (sessionId: string) =>
  chatDatabase()
    .prepare("update messages set stopped = 1 where session_id = ? and role = 'assistant'")
    .run(sessionId)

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
const { chatDatabase, closeChatDatabase } = await import('../../shared/chat/chat-db.js')
const { saveStoredPause } = await import('../../shared/chat/pauses.js')
const { createSharedTask, deleteSharedTask, listLatestSharedBoard, updateSharedTask } =
  await import('../../shared/chat/shared-store.js')
const { readSettingsOr, updateSettings } = await import('../../shared/settings/settings.js')
const { parseApprovalRules } = await import('../../shared/settings/approvals.js')
const { settingsKeys } = await import('../../shared/settings/settings-keys.js')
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

const startSession = (
  id: string,
  text: string,
  squadId?: string,
  agentRefs?: { agentId: string; name: string }[],
) =>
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
    undefined,
    squadId,
    agentRefs,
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
  h.sentEvents.length = 0
  h.scriptFor = null
  h.signals.length = 0
  h.contexts.length = 0
  h.executed.length = 0
  h.slowRun = null
  h.limits = { limitsEnabled: false, maxRounds: 100, maxCalls: 100, maxExtensions: 0 }
  h.openTurn = null
  h.promptUpdate = null
  h.toolAdditions = []
  h.extraTools = []
  h.toolCalls.length = 0
  h.promptDigests = {
    custom: 'c',
    agent: 'a',
    instructions: 'i',
    skills: 's',
    toolGuidelines: 't',
    deferredTools: 'd',
    unavailableTools: 'u',
    delegation: 'del',
    subagentContext: 'sub',
  }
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

    h.scripts.push(() => ({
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

  it('appends a prompt update as a system message only when the prompt inputs changed', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('first answer'))
    await startSession(id, 'first')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'first answer'
    })

    h.scripts.push(textStream('second answer'))
    await invoke('chat:send', id, 'second', [], undefined)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'second answer'
    })

    const unchanged = h.contexts.at(-1) as {
      systemPrompt: string
      messages: { role: string }[]
    }

    expect(unchanged.systemPrompt).toBe('system prompt')
    expect(unchanged.messages.some((message) => message.role === 'system')).toBe(false)

    h.promptUpdate = '<context-update>changed AGENTS.md</context-update>'
    h.promptDigests = { ...h.promptDigests, instructions: 'changed' }
    h.scripts.push(textStream('third answer'))
    await invoke('chat:send', id, 'third', [], undefined)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'third answer'
    })

    const changed = h.contexts.at(-1) as {
      systemPrompt: string
      messages: { role: string; content?: unknown }[]
    }
    const turnSeq = (await stateOf(id))?.session.messages.find(
      (message) => message.content === 'third',
    )?.seq

    expect(changed.systemPrompt).toBe('system prompt')
    expect(changed.messages.at(-1)).toMatchObject({
      role: 'system',
      content: '<context-update>changed AGENTS.md</context-update>',
    })
    expect(
      chatDatabase()
        .prepare('select updates, update_seq from prompt_state where session_id = ?')
        .get(id),
    ).toEqual({
      updates: '<context-update>changed AGENTS.md</context-update>',
      update_seq: turnSeq,
    })

    h.scripts.push(textStream('fourth answer'))
    await invoke('chat:send', id, 'fourth', [], undefined)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'fourth answer'
    })

    expect(
      chatDatabase().prepare('select update_seq from prompt_state where session_id = ?').get(id),
    ).toEqual({ update_seq: turnSeq })
  })

  it('announces newly declared tools through the transcript without changing the frozen list', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('first answer'))
    await startSession(id, 'first')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'first answer'
    })

    const frozen = () =>
      chatDatabase().prepare('select tool_names from sessions where id = ?').get(id) as {
        tool_names: string | null
      }

    const before = frozen().tool_names
    expect(before).toContain('bash')

    h.toolAdditions = [
      { name: 'extra_tool', description: 'Extra', parameters: { type: 'object', properties: {} } },
    ]
    h.scripts.push(textStream('second answer'))
    await invoke('chat:send', id, 'second', [], undefined)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'second answer'
    })

    const sent = h.contexts.at(-1) as {
      messages: { role: string; toolsAdded?: { name: string }[] }[]
    }
    const declares = (messages: { role: string; toolsAdded?: { name: string }[] }[]) =>
      messages.filter(
        (message) =>
          message.role === 'system' &&
          message.toolsAdded?.some((tool) => tool.name === 'extra_tool'),
      )

    expect(declares(sent.messages)).toHaveLength(1)
    expect(frozen().tool_names).toBe(before)

    h.toolAdditions = []
    h.scripts.push(textStream('third answer'))
    await invoke('chat:send', id, 'third', [], undefined)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'third answer'
    })

    const replayed = h.contexts.at(-1) as {
      messages: { role: string; toolsAdded?: { name: string }[] }[]
    }

    expect(declares(replayed.messages)).toHaveLength(1)
  })

  it('absorbs a steered prompt into the reply in flight at the tool-round boundary', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let toolStarted = false
    const toolCall = { id: 'call-steer', name: 'slow', arguments: {} }

    h.slowRun = async () => {
      toolStarted = true
      await gate.promise

      return { content: [{ type: 'text', text: 'slow ok' }] }
    }
    h.scripts.push(toolScript(toolCall))
    h.scripts.push(textStream('urgent answer'))
    h.scripts.push(textStream('second answer'))

    await startSession(id, 'first')
    await waitFor(() => toolStarted)

    await invoke('chat:enqueue', id, 'second', [], undefined)
    expect(await invoke('chat:steer', id, 'urgent', [], undefined)).toBe(true)

    const during = await stateOf(id)

    expect(during?.streaming).toBe(true)
    expect(during?.queue.map((prompt) => prompt.text)).toEqual(['urgent', 'second'])
    expect(during?.queue.map((prompt) => prompt.mode)).toEqual(['steer', 'followUp'])

    gate.resolve()

    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.queue.length === 0 && state.session.messages.length === 4
    })

    const messages = (await stateOf(id))?.session.messages ?? []

    // The steered prompt joins the reply in flight: no second user row, no second reply row
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ])
    expect(
      messages.filter((message) => message.role === 'user').map((message) => message.content),
    ).toEqual(['first', 'second'])
    expect(messages[1]).toMatchObject({ role: 'assistant', content: 'urgent answer' })
    expect(messages[1]?.stopped).toBeFalsy()
    expect(messages[1]?.error).toBeFalsy()
    expect(messages[1]?.parts).toContainEqual(
      expect.objectContaining({
        id: during?.queue[0]?.id,
        type: 'prompt',
        text: 'urgent',
      }),
    )
    expect(messages[3]?.content).toBe('second answer')

    // The steered prompt reads the round it waited for, tool result included
    const urgentContext = JSON.stringify((h.contexts[1] as { messages: unknown }).messages)

    expect(urgentContext).toContain('slow ok')
    expect(urgentContext).toContain('urgent')
  })

  it('leaves a steered prompt queued when it is removed before the boundary', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let toolStarted = false

    h.slowRun = async () => {
      toolStarted = true
      await gate.promise

      return { content: [{ type: 'text', text: 'slow ok' }] }
    }
    h.scripts.push(toolScript({ id: 'call-drop-steer', name: 'slow', arguments: {} }))
    h.scripts.push(textStream('plain answer'))

    await startSession(id, 'first')
    await waitFor(() => toolStarted)

    expect(await invoke('chat:steer', id, 'dropped', [], undefined)).toBe(true)

    const queued = (await stateOf(id))?.queue[0]

    await invoke('chat:removeQueued', id, queued?.id ?? '')
    gate.resolve()

    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.length === 2
    })

    const messages = (await stateOf(id))?.session.messages ?? []

    expect(messages[1]?.content).toBe('plain answer')
    expect(messages[1]?.parts?.some((part) => part.type === 'prompt')).toBe(false)
    expect((await stateOf(id))?.queue).toEqual([])
  })

  it('absorbs a steered prompt with a picture and replays its bytes on the next request', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let toolStarted = false

    h.slowRun = async () => {
      toolStarted = true
      await gate.promise

      return { content: [{ type: 'text', text: 'slow ok' }] }
    }
    h.scripts.push(toolScript({ id: 'call-steer-image', name: 'slow', arguments: {} }))
    h.scripts.push(textStream('saw it'))

    await startSession(id, 'first')
    await waitFor(() => toolStarted)

    const tinyPng =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const image = { data: tinyPng, mimeType: 'image/png', name: 'shot.png' }

    expect(await invoke('chat:steer', id, 'look', [image], undefined)).toBe(true)
    gate.resolve()

    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.length === 2
    })

    const state = await stateOf(id)
    const reply = state?.session.messages[1]
    const prompt = reply?.parts?.find((part) => part.type === 'prompt')
    const picture = prompt?.type === 'prompt' ? prompt.images?.[0] : undefined

    expect(picture).toMatchObject({ mimeType: 'image/png', name: 'shot.png' })
    // Broadcast parts carry the reference, never the bytes
    expect(picture && 'data' in picture ? picture.data : undefined).toBeUndefined()

    const { readMessageImage } = await import('../../shared/chat/chat-store.js')

    expect(readMessageImage(reply?.id ?? '', picture?.id ?? '')).toMatchObject({
      data: tinyPng,
      mimeType: 'image/png',
    })
    expect(JSON.stringify((h.contexts[1] as { messages: unknown }).messages)).toContain(tinyPng)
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

  it('keeps queued follow-ups after a failed run by default', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        started = true
        await gate.promise
        yield {
          type: 'done',
          message: { ...replyMessage(''), stopReason: 'error', errorMessage: 'boom' },
        }
      },
      result: async () => ({ ...replyMessage(''), stopReason: 'error', errorMessage: 'boom' }),
    }))
    h.scripts.push(textStream('should not run'))

    await startSession(id, 'first prompt')
    await waitFor(() => started)
    await invoke('chat:enqueue', id, 'waiting prompt', [], undefined)

    gate.resolve()
    await waitFor(() => !isBusy(id))

    const failed = await stateOf(id)

    expect(h.contexts).toHaveLength(1)
    expect(failed?.queue.map((prompt) => prompt.text)).toEqual(['waiting prompt'])
    expect(failed?.session.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(failed?.session.messages[1]?.error).toContain('boom')
  })

  it('drains queued follow-ups after a failed run when afterFailedRun is continue', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    updateSettings({ [settingsKeys.chat.afterFailedRun]: 'continue' })

    try {
      h.scripts.push(() => ({
        async *[Symbol.asyncIterator]() {
          started = true
          await gate.promise
          yield {
            type: 'done',
            message: { ...replyMessage(''), stopReason: 'error', errorMessage: 'boom' },
          }
        },
        result: async () => ({ ...replyMessage(''), stopReason: 'error', errorMessage: 'boom' }),
      }))
      h.scripts.push(textStream('continued answer'))

      await startSession(id, 'first prompt')
      await waitFor(() => started)
      await invoke('chat:enqueue', id, 'follow up', [], undefined)

      gate.resolve()
      await waitFor(async () => {
        const state = await stateOf(id)
        return !isBusy(id) && state?.session.messages.length === 4
      })

      const settled = await stateOf(id)

      expect(h.contexts).toHaveLength(2)
      expect(settled?.queue).toEqual([])
      expect(settled?.session.messages[3]?.content).toBe('continued answer')
    } finally {
      updateSettings({ [settingsKeys.chat.afterFailedRun]: null })
    }
  })

  it('clears queued follow-ups after a failed run when afterFailedRun is withdraw', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    updateSettings({ [settingsKeys.chat.afterFailedRun]: 'withdraw' })

    try {
      h.scripts.push(() => ({
        async *[Symbol.asyncIterator]() {
          started = true
          await gate.promise
          yield {
            type: 'done',
            message: { ...replyMessage(''), stopReason: 'error', errorMessage: 'boom' },
          }
        },
        result: async () => ({ ...replyMessage(''), stopReason: 'error', errorMessage: 'boom' }),
      }))
      h.scripts.push(textStream('should not run'))

      await startSession(id, 'first prompt')
      await waitFor(() => started)
      await invoke('chat:enqueue', id, 'cleared prompt', [], undefined)

      gate.resolve()
      await waitFor(() => !isBusy(id))

      const failed = await stateOf(id)

      expect(h.contexts).toHaveLength(1)
      expect(failed?.queue).toEqual([])
      expect(failed?.session.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    } finally {
      updateSettings({ [settingsKeys.chat.afterFailedRun]: null })
    }
  })

  it('absorbs all steered prompts in order when steeringMode is all', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let toolStarted = false
    const toolCall = { id: 'call-steer-all', name: 'slow', arguments: {} }

    updateSettings({ [settingsKeys.chat.steeringMode]: 'all' })

    try {
      h.slowRun = async () => {
        toolStarted = true
        await gate.promise

        return { content: [{ type: 'text', text: 'slow ok' }] }
      }
      h.scripts.push(toolScript(toolCall))
      h.scripts.push(textStream('both handled'))

      await startSession(id, 'first')
      await waitFor(() => toolStarted)

      expect(await invoke('chat:steer', id, 'steer one', [], undefined)).toBe(true)
      expect(await invoke('chat:steer', id, 'steer two', [], undefined)).toBe(true)

      const during = await stateOf(id)

      expect(during?.queue.map((prompt) => prompt.text)).toEqual(['steer one', 'steer two'])

      gate.resolve()
      await waitFor(() => !isBusy(id))

      const settled = await stateOf(id)
      const promptParts = (settled?.session.messages[1]?.parts ?? []).filter(
        (part) => part.type === 'prompt',
      )

      expect(settled?.queue).toEqual([])
      expect(promptParts.map((part) => (part.type === 'prompt' ? part.text : ''))).toEqual([
        'steer one',
        'steer two',
      ])

      const nextContext = JSON.stringify((h.contexts[1] as { messages: unknown }).messages)
      const firstIndex = nextContext.indexOf('steer one')
      const secondIndex = nextContext.indexOf('steer two')

      expect(firstIndex).toBeGreaterThan(-1)
      expect(secondIndex).toBeGreaterThan(firstIndex)
    } finally {
      updateSettings({ [settingsKeys.chat.steeringMode]: null })
    }
  })

  it('merges queued follow-ups into one turn when followUpMode is all', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    updateSettings({ [settingsKeys.chat.followUpMode]: 'all' })

    try {
      h.scripts.push(() => ({
        async *[Symbol.asyncIterator]() {
          started = true
          await gate.promise
          yield { type: 'done', message: replyMessage('first answer') }
        },
        result: async () => replyMessage('first answer'),
      }))
      h.scripts.push(textStream('merged answer'))

      await startSession(id, 'first prompt')
      await waitFor(() => started)
      await invoke('chat:enqueue', id, 'follow one', [], undefined)
      await invoke('chat:enqueue', id, 'follow two', [], undefined)

      gate.resolve()
      await waitFor(async () => {
        const state = await stateOf(id)
        return !isBusy(id) && state?.session.messages.length === 4
      })

      const settled = await stateOf(id)

      expect(h.contexts).toHaveLength(2)
      expect(settled?.queue).toEqual([])
      expect(settled?.session.messages[2]?.content).toBe('follow one\n\nfollow two')
      expect(settled?.session.messages[3]?.content).toBe('merged answer')
    } finally {
      updateSettings({ [settingsKeys.chat.followUpMode]: null })
    }
  })

  it('restores all merged follow-ups separately when draining fails to start', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    updateSettings({ [settingsKeys.chat.followUpMode]: 'all' })

    try {
      h.scripts.push(() => ({
        async *[Symbol.asyncIterator]() {
          started = true
          await gate.promise
          yield { type: 'done', message: replyMessage('first answer') }
        },
        result: async () => replyMessage('first answer'),
      }))

      await startSession(id, 'first prompt')
      await waitFor(() => started)
      await invoke('chat:enqueue', id, 'follow one', [], undefined)
      await invoke('chat:enqueue', id, 'follow two', [], undefined)

      setModelProviderDisabled(provider, true)
      gate.resolve()

      await waitFor(async () => (await stateOf(id))?.error !== undefined)
      await waitFor(() => !isBusy(id))

      const failed = await stateOf(id)

      expect(failed?.error).toContain('chat.providerDisabled')
      expect(failed?.queue.map((prompt) => prompt.text)).toEqual(['follow one', 'follow two'])
    } finally {
      setModelProviderDisabled(provider, false)
      updateSettings({ [settingsKeys.chat.followUpMode]: null })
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
      sessionRefs: [],
      agentRefs: [],
    })
    expect((await stateOf(id))?.queue.map((prompt) => prompt.text)).toEqual(['two'])

    await invoke('chat:removeQueued', id, second.id)
    expect((await stateOf(id))?.queue).toEqual([])

    gate.resolve()
    await waitFor(() => !isBusy(id))
  })

  it('sends a queued prompt next by promoting it and steering the current run', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let started = false

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        started = true
        yield { type: 'text_delta', delta: 'seed answer' }
        await gate.promise
        yield { type: 'done', message: replyMessage('seed answer') }
      },
      result: async () => replyMessage('seed answer'),
    }))
    h.scripts.push(textStream('second answer'))
    h.scripts.push(textStream('first answer'))

    await startSession(id, 'seed')
    await waitFor(() => started)

    await invoke('chat:enqueue', id, 'first', [], undefined)
    await invoke('chat:enqueue', id, 'second', [], undefined)

    const queued = (await stateOf(id))?.queue ?? []

    expect(queued.map((prompt) => prompt.text)).toEqual(['first', 'second'])
    expect(await invoke('chat:sendQueuedNow', id, queued[1].id)).toBe(true)
    expect((await stateOf(id))?.streaming).toBe(true)
    expect((await stateOf(id))?.queue.map((prompt) => prompt.mode)).toEqual(['steer', 'followUp'])

    gate.resolve()
    await waitFor(async () => !isBusy(id) && (await stateOf(id))?.session.messages.length === 4)

    const done = await stateOf(id)
    const users = (done?.session.messages ?? [])
      .filter((message) => message.role === 'user')
      .map((message) => message.content)

    expect(users).toEqual(['seed', 'first'])
    expect(done?.session.messages[1]?.parts).toContainEqual(
      expect.objectContaining({ id: queued[1]?.id, type: 'prompt', text: 'second' }),
    )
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

    markLastReplyStopped(id)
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

  it('sends the earlier half of a continued reply back to the model', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('first answer'))
    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.some((m) => m.role === 'assistant'))
    })

    markLastReplyStopped(id)
    h.contexts.length = 0
    h.scripts.push(textStream(' continued'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.content.includes('continued'))
    })

    const sent = h.contexts.at(-1) as { messages: { role: string; content: unknown }[] }

    expect(sent.messages.some((message) => message.role === 'assistant')).toBe(true)
  })

  it('continues a failed reply from its half-written answer', async () => {
    const id = nextSessionId()
    const failure = {
      role: 'assistant',
      content: [],
      usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 },
      stopReason: 'error',
      errorMessage: 'rate limited',
      timestamp: Date.now(),
    }

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', delta: 'first half' }
        yield { type: 'error', reason: 'error', error: failure }
      },
      result: async () => failure,
    }))

    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.error)
    })

    expect((await stateOf(id))?.session.messages.at(-1)).toMatchObject({
      content: 'first half',
      error: 'rate limited',
    })

    h.contexts.length = 0
    h.scripts.push(textStream(' continued'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)
      const last = state?.session.messages.at(-1)

      return !isBusy(id) && Boolean(last?.content.includes('continued'))
    })

    const last = (await stateOf(id))?.session.messages.at(-1)

    expect(last?.content).toBe('first half continued')
    expect(last?.error).toBeUndefined()

    const sent = h.contexts.at(-1) as { messages: { role: string; content: unknown }[] }
    const assistant = sent.messages.find((message) => message.role === 'assistant') as
      | { stopReason?: string; content: { type: string; text?: string }[] }
      | undefined

    expect(assistant).toMatchObject({ stopReason: 'aborted' })
    expect(assistant?.content[0]).toMatchObject({ type: 'text', text: 'first half' })
  })

  it('retries the original request when a failed reply wrote nothing', async () => {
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

    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.error)
    })

    h.contexts.length = 0
    h.scripts.push(textStream('second try'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'second try'
    })

    const sent = h.contexts.at(-1) as { messages: { role: string; content: unknown }[] }

    expect(sent.messages.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(sent.messages.filter((message) => message.role === 'assistant')).toHaveLength(0)
  })

  it('keeps the earlier round once and adds only the failed tail when continuing', async () => {
    const id = nextSessionId()
    const call = { id: 'call-round-1', name: 'slow', arguments: {} }
    const failure = {
      role: 'assistant',
      content: [],
      usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 },
      stopReason: 'error',
      errorMessage: 'rate limited',
      timestamp: Date.now(),
    }

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', delta: 'first round' }
        yield { type: 'toolcall_end', toolCall: call }
        yield { type: 'done', message: replyMessage('first round', [call]) }
      },
      result: async () => replyMessage('first round', [call]),
    }))
    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', delta: 'second half' }
        yield { type: 'error', reason: 'error', error: failure }
      },
      result: async () => failure,
    }))

    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.error)
    })

    h.contexts.length = 0
    h.scripts.push(textStream(' continued'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)
      const last = state?.session.messages.at(-1)

      return !isBusy(id) && Boolean(last?.content.includes('continued'))
    })

    const sent = JSON.stringify((h.contexts.at(-1) as { messages: unknown }).messages)

    expect(sent.match(/first round/g)).toHaveLength(1)
    expect(sent.match(/second half/g)).toHaveLength(1)
  })

  it('continues a stopped reply that wrote nothing by retrying the request', async () => {
    const id = nextSessionId()
    let started = false

    h.scripts.push((options) => ({
      async *[Symbol.asyncIterator]() {
        started = true
        yield { type: 'text_start', contentIndex: 0 }
        await new Promise<void>((resolve) => {
          if (options.signal.aborted) {
            resolve()
          } else {
            options.signal.addEventListener('abort', () => resolve(), { once: true })
          }
        })
      },
      result: async () => ({ ...replyMessage(''), stopReason: 'aborted' }),
    }))

    await startSession(id, 'explain')
    await waitFor(() => started)
    expect(await invoke('chat:abort', id, 'now')).toBe(true)
    await waitFor(async () => {
      const state = await stateOf(id)
      const last = state?.session.messages.at(-1)

      return !isBusy(id) && last?.role === 'assistant' && last.stopped === true
    })

    h.contexts.length = 0
    h.scripts.push(textStream('second try'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'second try'
    })

    const sent = h.contexts.at(-1) as { messages: { role: string }[] }

    expect(sent.messages.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(sent.messages.filter((message) => message.role === 'assistant')).toHaveLength(0)
  })

  it('continues a reply cut at the output token limit', async () => {
    const id = nextSessionId()
    const truncated = {
      ...replyMessage('cut off here'),
      usage: { input: 10, output: 8_192, cacheRead: 0, cacheWrite: 0, totalTokens: 8_202 },
      stopReason: 'length',
    }

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', delta: 'cut off here' }
        yield { type: 'done', message: truncated }
      },
      result: async () => truncated,
    }))

    await startSession(id, 'write a long story')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'cut off here'
    })

    expect((await stateOf(id))?.session.messages.at(-1)?.truncated).toBe(true)

    h.scripts.push(textStream(' and the end'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)
      const last = state?.session.messages.at(-1)

      return !isBusy(id) && Boolean(last?.content.includes('and the end'))
    })

    const last = (await stateOf(id))?.session.messages.at(-1)

    expect(last?.content).toBe('cut off here and the end')
    expect(last?.truncated).toBeUndefined()
  })

  it('refuses to continue a finished reply and to regenerate an abnormal one', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('answer'))
    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'answer'
    })

    await expect(invoke('chat:continueReply', id)).rejects.toMatchObject({
      code: 'chat.continueMissingReply',
    })

    markLastReplyStopped(id)
    await expect(invoke('chat:regenerate', id)).rejects.toMatchObject({
      code: 'chat.regenerateIncomplete',
    })
  })

  it('writes the streaming answer to the transcript as an aborted entry until its round lands', async () => {
    const id = nextSessionId()
    const gate = deferred()
    const message = replyMessage('partial answer')
    const transcriptOf = () =>
      (
        chatDatabase()
          .prepare(`select transcript from messages where session_id = ? and role = 'assistant'`)
          .get(id) as { transcript: string | null } | undefined
      )?.transcript ?? ''

    h.scripts.push(() => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', delta: 'partial ' }
        await gate.promise
        yield { type: 'text_delta', delta: 'answer' }
        yield { type: 'done', message }
      },
      result: async () => message,
    }))

    await startSession(id, 'explain')
    await waitFor(() => transcriptOf().includes('partial '))

    const partial = JSON.parse(transcriptOf()) as {
      role: string
      stopReason?: string
      content: { type: string; text?: string }[]
    }[]

    expect(partial).toHaveLength(1)
    expect(partial[0]).toMatchObject({ role: 'assistant', stopReason: 'aborted' })
    expect(partial[0]?.content[0]).toMatchObject({ type: 'text', text: 'partial ' })

    gate.resolve()
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'partial answer'
    })

    const final = JSON.parse(transcriptOf()) as typeof partial

    expect(final.filter((entry) => entry.stopReason === 'aborted')).toEqual([])
    expect(final.filter((entry) => entry.role === 'assistant')).toHaveLength(1)
  })

  it('shows an interrupted reply its partial answer when it is continued', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('first half'))
    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.content)
    })

    // What a crash mid-stream left behind: the reply row with its partial answer, marked aborted
    const partial = [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'first ' }],
        api: 'openai-completions',
        provider: 'test',
        model: 'm',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'aborted',
        timestamp: 1,
      },
    ]

    chatDatabase()
      .prepare(
        `update messages set interrupted = 1, transcript = ? where session_id = ? and role = 'assistant'`,
      )
      .run(JSON.stringify(partial), id)

    h.contexts.length = 0
    h.scripts.push(textStream(' second half'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.content.endsWith('second half'))
    })

    const sent = h.contexts.at(-1) as { messages: { role: string; content: unknown }[] }
    const assistant = sent.messages.find((message) => message.role === 'assistant') as
      | { stopReason?: string; content: { type: string; text?: string }[] }
      | undefined

    expect(assistant).toMatchObject({ stopReason: 'aborted' })
    expect(assistant?.content[0]).toMatchObject({ type: 'text', text: 'first ' })
  })

  it('applies an answer to a question restored after a crash and continues the reply', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('before asking'))
    await startSession(id, 'first prompt')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'before asking'
    })

    const replyId = (
      chatDatabase()
        .prepare(`select id from messages where session_id = ? and role = 'assistant'`)
        .get(id) as { id: string }
    ).id
    const questions = [
      {
        header: 'choice',
        question: 'Which one?',
        multiSelect: false,
        allowFreeformInput: true,
        options: [],
      },
    ]
    const transcript = [
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'before asking' },
          { type: 'toolCall', id: 'ask-1', name: 'ask_user', arguments: { questions } },
        ],
        api: 'openai-completions',
        provider: 'test',
        model: 'm',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'toolUse',
        timestamp: 1,
      },
      {
        role: 'toolResult',
        toolCallId: 'ask-1',
        toolName: 'ask_user',
        content: [{ type: 'text', text: 'interrupted' }],
        isError: true,
        timestamp: 2,
      },
    ]
    const parts = [
      { id: 'p0', type: 'text', text: 'before asking' },
      {
        id: 'ask-1',
        type: 'tool',
        name: 'ask_user',
        input: '{}',
        output: 'interrupted',
        isError: true,
      },
    ]

    chatDatabase()
      .prepare(
        'update messages set interrupted = 1, finished = 1, parts = ?, transcript = ? where id = ?',
      )
      .run(JSON.stringify(parts), JSON.stringify(transcript), replyId)
    saveStoredPause({
      requestId: 'restored-question-1',
      sessionId: id,
      kind: 'question',
      callId: 'ask-1',
      payload: { questions },
    })

    const restored = await stateOf(id)

    expect(restored?.questionnaire).toMatchObject({
      requestId: 'restored-question-1',
      restored: true,
    })

    h.contexts.length = 0
    h.scripts.push(textStream(' after answer'))
    await invoke('chat:answerQuestion', 'restored-question-1', {
      choice: { selected: ['A'], freeText: null, skipped: false },
    })

    await waitFor(async () => {
      const state = await stateOf(id)

      return (
        !isBusy(id) && Boolean(state?.session.messages.at(-1)?.content.endsWith('after answer'))
      )
    })

    const stored = chatDatabase()
      .prepare('select parts, transcript from messages where id = ?')
      .get(replyId) as { parts: string; transcript: string }
    const entries = JSON.parse(stored.transcript) as {
      role: string
      toolCallId?: string
      isError?: boolean
      content: { text?: string }[]
    }[]
    const result = entries.find(
      (entry) => entry.role === 'toolResult' && entry.toolCallId === 'ask-1',
    )

    expect(result?.isError).toBe(false)
    expect(result?.content[0]?.text).toContain('- choice (Which one?): A')

    const sent = h.contexts.at(-1) as { messages: unknown }

    expect(JSON.stringify(sent.messages)).toContain('- choice (Which one?): A')
  })

  it('applies an approval restored after a crash as a rule and continues the reply', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('waiting'))
    await startSession(id, 'run a command')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'waiting'
    })

    const replyId = (
      chatDatabase()
        .prepare(`select id from messages where session_id = ? and role = 'assistant'`)
        .get(id) as { id: string }
    ).id
    const transcript = [
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'bash-1', name: 'bash', arguments: { command: 'ls' } }],
        api: 'openai-completions',
        provider: 'test',
        model: 'm',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'toolUse',
        timestamp: 1,
      },
      {
        role: 'toolResult',
        toolCallId: 'bash-1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'interrupted' }],
        isError: true,
        timestamp: 2,
      },
    ]
    const parts = [
      {
        id: 'bash-1',
        type: 'tool',
        name: 'bash',
        input: '{}',
        output: 'interrupted',
        isError: true,
      },
    ]

    chatDatabase()
      .prepare(
        'update messages set interrupted = 1, finished = 1, parts = ?, transcript = ? where id = ?',
      )
      .run(JSON.stringify(parts), JSON.stringify(transcript), replyId)
    saveStoredPause({
      requestId: 'restored-approval-1',
      sessionId: id,
      kind: 'approval',
      callId: 'bash-1',
      payload: {
        partId: 'bash-1',
        tool: 'bash',
        command: ['ls'],
        reason: 'guarded',
        rememberable: true,
      },
      scope: 'ls',
    })

    const restored = await stateOf(id)

    expect(restored?.approval).toMatchObject({
      requestId: 'restored-approval-1',
      tool: 'bash',
      restored: true,
    })

    h.scripts.push(textStream(' done'))
    await invoke('chat:answerApproval', 'restored-approval-1', 'approved', false)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.content.endsWith('done'))
    })

    const rules = parseApprovalRules(readSettingsOr()[settingsKeys.tools.approvals])

    expect(rules).toContainEqual({ tool: 'bash', arg: 'ls', action: 'allow' })
  })

  it('writes a refusal to a restored approval into the transcript and continues the reply', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('waiting'))
    await startSession(id, 'run a command')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'waiting'
    })

    const replyId = (
      chatDatabase()
        .prepare(`select id from messages where session_id = ? and role = 'assistant'`)
        .get(id) as { id: string }
    ).id
    const transcript = [
      {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'bash-r', name: 'bash', arguments: { command: 'rm' } }],
        api: 'openai-completions',
        provider: 'test',
        model: 'm',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'toolUse',
        timestamp: 1,
      },
      {
        role: 'toolResult',
        toolCallId: 'bash-r',
        toolName: 'bash',
        content: [{ type: 'text', text: 'interrupted' }],
        isError: true,
        timestamp: 2,
      },
    ]
    const parts = [
      {
        id: 'bash-r',
        type: 'tool',
        name: 'bash',
        input: '{}',
        output: 'interrupted',
        isError: true,
      },
    ]

    chatDatabase()
      .prepare(
        'update messages set interrupted = 1, finished = 1, parts = ?, transcript = ? where id = ?',
      )
      .run(JSON.stringify(parts), JSON.stringify(transcript), replyId)
    saveStoredPause({
      requestId: 'restored-approval-reject',
      sessionId: id,
      kind: 'approval',
      callId: 'bash-r',
      payload: {
        partId: 'bash-r',
        tool: 'bash',
        command: ['rm'],
        reason: 'guarded',
        rememberable: true,
      },
      scope: 'rm',
    })

    h.scripts.push(textStream(' refused'))
    await invoke('chat:answerApproval', 'restored-approval-reject', 'rejected', false)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.content.endsWith('refused'))
    })

    const stored = chatDatabase()
      .prepare('select parts, transcript from messages where id = ?')
      .get(replyId) as { parts: string; transcript: string }
    const entries = JSON.parse(stored.transcript) as {
      role: string
      toolCallId?: string
      isError?: boolean
      content: { text?: string }[]
    }[]
    const result = entries.find(
      (entry) => entry.role === 'toolResult' && entry.toolCallId === 'bash-r',
    )

    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toContain('The user denied permission for the "bash" call')

    const rules = parseApprovalRules(readSettingsOr()[settingsKeys.tools.approvals])

    expect(rules).not.toContainEqual({ tool: 'bash', arg: 'rm', action: 'allow' })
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

  it('injects referenced session context into the frozen transcript without polluting message content', async () => {
    const store = await import('../../shared/chat/chat-store.js')
    const sourceId = nextSessionId()
    const targetId = nextSessionId()

    h.scripts.push(textStream('Use UUID keys for session references.'))
    await startSession(sourceId, 'How should we key session refs?')
    await waitFor(async () => {
      const state = await stateOf(sourceId)

      return (
        !isBusy(sourceId) && state?.session.messages.at(-1)?.content.includes('UUID keys') === true
      )
    })
    store.renameChatSession(sourceId, 'Ref Design')

    const contextTextOf = (context: unknown) => {
      const messages =
        (context as { messages?: { role?: string; content?: unknown }[] })?.messages ?? []

      return messages
        .map((message) => {
          if (typeof message.content === 'string') {
            return message.content
          }

          if (Array.isArray(message.content)) {
            return message.content
              .flatMap((block) =>
                block &&
                typeof block === 'object' &&
                'type' in block &&
                block.type === 'text' &&
                'text' in block
                  ? [String(block.text)]
                  : [],
              )
              .join('\n')
          }

          return ''
        })
        .join('\n')
    }

    h.contexts.length = 0
    h.scripts.push(textStream('Got the design.'))
    await invoke(
      'chat:start',
      targetId,
      defaultChatContainerId,
      null,
      { providerId: 'test', modelId: 'm' },
      'off',
      'Follow @Ref Design',
      [],
      undefined,
      [{ sessionId: sourceId, title: 'Ref Design' }],
    )
    await waitFor(async () => {
      const state = await stateOf(targetId)

      return !isBusy(targetId) && state?.session.messages.at(-1)?.content === 'Got the design.'
    })

    const firstSent = contextTextOf(h.contexts[0])
    expect(firstSent).toContain('<referenced-session')
    expect(firstSent).toContain('mode="full"')
    expect(firstSent).toContain('Use UUID keys for session references.')

    const targetState = await stateOf(targetId)
    const promptMessage = targetState?.session.messages.find((message) => message.role === 'user')
    expect(promptMessage?.content).toBe('Follow @Ref Design')
    expect(promptMessage?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'session-ref', sessionId: sourceId, title: 'Ref Design' }),
      ]),
    )

    // Deleting the referenced session must not alter the already-frozen first turn transcript.
    store.deleteChatSession(sourceId, 'test-cleanup')
    h.contexts.length = 0
    h.scripts.push(textStream('Still remember it.'))
    await invoke('chat:send', targetId, 'Repeat the key decision', [], undefined)
    await waitFor(async () => {
      const state = await stateOf(targetId)

      return !isBusy(targetId) && state?.session.messages.at(-1)?.content === 'Still remember it.'
    })

    const secondSent = contextTextOf(h.contexts[0])
    expect(secondSent).toContain('mode="full"')
    expect(secondSent).toContain('Use UUID keys for session references.')
    expect(secondSent).not.toContain('status="missing"')
  })

  it('ends the turn without a follow-up request when every tool returns control.terminate', async () => {
    const id = nextSessionId()
    const toolCall = { id: 'call-term', name: 'slow', arguments: {} }

    h.slowRun = async () =>
      ({
        content: [{ type: 'text', text: 'finished cleanly' }],
        control: { terminate: true },
      }) as never
    h.scripts.push(toolScript(toolCall))
    h.scripts.push(textStream('should not run'))

    await startSession(id, 'run terminal tool')
    await waitFor(() => !isBusy(id))

    const settled = await stateOf(id)
    const reply = settled?.session.messages.at(-1)

    expect(h.contexts).toHaveLength(1)
    expect(settled?.error).toBeUndefined()
    expect(reply?.role).toBe('assistant')
    expect(reply?.error).toBeFalsy()
    expect(reply?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'tool', id: 'call-term', output: 'finished cleanly' }),
      ]),
    )
  })

  it('spawns a persisted synchronous explore subagent and links childSessionId', async () => {
    const id = nextSessionId()
    const exploreCall = {
      id: 'call-explore',
      name: 'explore',
      arguments: { prompt: 'find widgets', title: 'Widget scan' },
    }

    h.scripts.push(toolScript(exploreCall))
    h.scripts.push(textStream('Found 3 widgets.'))
    h.scripts.push(textStream('Parent done.'))

    await startSession(id, 'delegate search', undefined, [{ agentId: 'explore', name: 'Explore' }])
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'Parent done.'
    })

    const subagents = (await invoke('chat:listSubagents', id)) as {
      id: string
      kind: string
      title: string
      running: boolean
      runStatus: string | null
    }[]

    expect(subagents).toHaveLength(1)
    expect(subagents[0]).toMatchObject({
      agentId: 'explore',
      agentName: 'Explore',
      title: 'Widget scan',
      running: false,
      runStatus: 'done',
    })

    const parentState = await stateOf(id)
    const explorePart = parentState?.session.messages[1]?.parts?.find(
      (part) => part.type === 'tool' && part.id === 'call-explore',
    )

    expect(explorePart).toMatchObject({
      type: 'tool',
      childSessionId: subagents[0]?.id,
      output: expect.stringContaining('Found 3 widgets.'),
    })

    const childState = await stateOf(subagents[0]!.id)

    expect(childState?.session.parentSessionId).toBe(id)
    expect(childState?.session.messages.at(-1)?.content).toBe('Found 3 widgets.')
  })

  it('dispatches SubagentStart and SubagentStop hooks for delegated child sessions', async () => {
    const events: { event: string; sessionId: string; agentType?: string }[] = []

    h.dispatch = async (event, input, ctx) => {
      const payload = input as { agent_type?: unknown }
      const context = ctx as { sessionId: string }

      events.push({
        event,
        sessionId: context.sessionId,
        ...(typeof payload.agent_type === 'string' ? { agentType: payload.agent_type } : {}),
      })

      return { results: [], additionalContext: [], notices: [] }
    }

    const id = nextSessionId()
    const exploreCall = {
      id: 'call-hook-explore',
      name: 'explore',
      arguments: { prompt: 'check hooks', title: 'Hook scan' },
    }

    h.scripts.push(toolScript(exploreCall))
    h.scripts.push(textStream('Hook scan done.'))
    h.scripts.push(textStream('Parent finished.'))

    await startSession(id, 'delegate with hooks', undefined, [
      { agentId: 'explore', name: 'Explore' },
    ])
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'Parent finished.'
    })

    const subagents = (await invoke('chat:listSubagents', id)) as { id: string }[]
    const childId = subagents[0]!.id
    const childEvents = events.filter((entry) => entry.sessionId === childId)

    expect(childEvents.map((entry) => entry.event)).toEqual([
      'SubagentStart',
      'SubagentStop',
      'MessageDisplay',
    ])
    expect(childEvents[0]?.agentType).toBe('explore')
    expect(childEvents[1]?.agentType).toBe('explore')
  })

  it('cascades parent abort and delete to background child subagents', async () => {
    const id = nextSessionId()
    const childGate = deferred()
    let childStarted = false
    let parentRound = 0
    const bgExplore = {
      id: 'call-bg-explore',
      name: 'explore',
      arguments: { prompt: 'long scan', background: true },
    }

    h.scriptFor = (options) => {
      if (options.sessionId === id) {
        parentRound += 1

        return parentRound === 1
          ? toolScript(bgExplore)()
          : textStream('Launched background scan.')()
      }

      return {
        async *[Symbol.asyncIterator]() {
          childStarted = true
          options.signal.addEventListener('abort', () => childGate.resolve(), { once: true })
          await childGate.promise
          yield {
            type: 'done',
            message: {
              ...replyMessage(''),
              stopReason: options.signal.aborted ? 'aborted' : 'stop',
            },
          }
        },
        result: async () => ({
          ...replyMessage(''),
          stopReason: options.signal.aborted ? 'aborted' : 'stop',
        }),
      }
    }

    await startSession(id, 'start background explore', undefined, [
      { agentId: 'explore', name: 'Explore' },
    ])
    await waitFor(() => childStarted)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'Launched background scan.'
    })

    const beforeAbort = (await invoke('chat:listSubagents', id)) as {
      id: string
      running: boolean
    }[]

    expect(beforeAbort).toHaveLength(1)
    expect(beforeAbort[0]?.running).toBe(true)

    await invoke('chat:abort', id, 'now')
    await waitFor(() => !isBusy(beforeAbort[0]!.id))

    const afterAbort = (await invoke('chat:listSubagents', id)) as {
      id: string
      running: boolean
    }[]

    expect(afterAbort[0]?.running).toBe(false)

    await invoke('chat:delete', id)
    expect(await stateOf(beforeAbort[0]!.id)).toBeNull()
  })

  it('runs an end-to-end squad workflow across delegate, shared_note, @mention handoff, and @leader wakeup', async () => {
    const id = nextSessionId()
    const nonSquadId = nextSessionId()
    let leaderTurns = 0
    let exploreTurns = 0
    let workerTurns = 0
    let workerSawMention = false
    let workerSawFindings = false

    const contextText = (context: unknown) => {
      const messages =
        (context as { messages?: { role?: string; content?: unknown }[] })?.messages ?? []

      return messages
        .map((message) => {
          if (typeof message.content === 'string') {
            return message.content
          }

          if (Array.isArray(message.content)) {
            return message.content
              .map((block) =>
                block && typeof block === 'object' && 'text' in block ? String(block.text) : '',
              )
              .join('\n')
          }

          return ''
        })
        .join('\n')
    }

    h.scripts.push(textStream('Regular chat reply.'))
    await startSession(nonSquadId, 'normal chat')
    await waitFor(async () => !isBusy(nonSquadId))

    h.scriptFor = (options, context) => {
      const joined = contextText(context)

      if (options.sessionId === id) {
        leaderTurns += 1

        if (leaderTurns === 1) {
          return toolScript({
            id: 'call-delegate-explore',
            name: 'delegate',
            arguments: {
              agent: 'explore',
              prompt: 'Locate route file',
              title: 'Locate routes',
              background: false,
            },
          })()
        }

        if (leaderTurns === 2) {
          return textStream('Delegated to explore.')()
        }

        return textStream('Health endpoint ready.')()
      }

      if (joined.includes('<shared-mention')) {
        workerTurns += 1

        if (joined.includes('findings.md')) {
          workerSawMention = true
        }

        if (workerTurns === 1) {
          return toolScript({
            id: 'call-read-note',
            name: 'shared_note',
            arguments: { action: 'read', name: 'findings.md' },
          })()
        }

        if (joined.includes('Routes live in src/routes.ts')) {
          workerSawFindings = true
        }

        if (workerTurns === 2) {
          return toolScript({
            id: 'call-post-leader',
            name: 'shared_board',
            arguments: {
              action: 'post',
              body: '@leader implemented health route.',
            },
          })()
        }

        return textStream('Implemented health route.')()
      }

      exploreTurns += 1

      if (exploreTurns === 1) {
        return toolScript({
          id: 'call-write-note',
          name: 'shared_note',
          arguments: {
            action: 'write',
            name: 'findings.md',
            content: 'Routes live in src/routes.ts',
          },
        })()
      }

      if (exploreTurns === 2) {
        return toolScript({
          id: 'call-post-worker',
          name: 'shared_board',
          arguments: {
            action: 'post',
            body: '@worker please implement based on findings.md',
          },
        })()
      }

      return textStream('Located src/routes.ts and handed off to worker.')()
    }

    await startSession(id, 'Add a health endpoint', 'dev-team')

    await waitFor(async () => {
      const state = await stateOf(id)
      const subagents = (await invoke('chat:listSubagents', id)) as {
        agentId: string
        running: boolean
        runStatus: string | null
      }[]

      return (
        !isBusy(id) &&
        state?.session.messages.some((m) => m.content === 'Health endpoint ready.') === true &&
        subagents.length === 2 &&
        subagents.every((child) => !child.running && child.runStatus === 'done')
      )
    })

    expect(workerSawMention).toBe(true)
    expect(workerSawFindings).toBe(true)

    const notes = (await invoke('chat:sharedNotes', id)) as { name: string; content: string }[]
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({
      name: 'findings.md',
      content: 'Routes live in src/routes.ts',
    })

    const renamed = (await invoke('chat:renameSharedNote', id, 'findings.md', 'report.md')) as {
      name: string
      content: string
    }
    expect(renamed).toMatchObject({ name: 'report.md', content: 'Routes live in src/routes.ts' })
    const afterRename = (await invoke('chat:sharedNotes', id)) as { name: string }[]
    expect(afterRename.map((note) => note.name)).toEqual(['report.md'])

    const board = listLatestSharedBoard(id, 500)
    expect(board.some((entry) => entry.kind === 'dispatch')).toBe(true)
    expect(
      board.some(
        (entry) =>
          entry.authorAgentId === 'explore' && entry.body.includes('@worker please implement'),
      ),
    ).toBe(true)
    expect(
      board.some(
        (entry) =>
          entry.authorAgentId === 'explore' &&
          entry.kind === 'result' &&
          entry.body.includes('Located src/routes.ts'),
      ),
    ).toBe(true)
    expect(
      board.some(
        (entry) =>
          entry.authorAgentId === 'worker' && entry.body.includes('@leader implemented health'),
      ),
    ).toBe(true)
    expect(
      board.some(
        (entry) =>
          entry.authorAgentId === 'worker' &&
          entry.kind === 'result' &&
          entry.body.includes('Implemented health route.'),
      ),
    ).toBe(true)
    expect(await invoke('chat:sharedNotes', nonSquadId)).toEqual([])

    await invoke('chat:delete', id)
    await expect(invoke('chat:sharedNotes', id)).rejects.toThrow()
  })

  it('keeps delegation off in a plain conversation and unlocks it when an agent is mentioned', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('plain answer'))
    await startSession(id, 'hello')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'plain answer'
    })

    expect(h.toolCalls[0]?.exclude).toEqual(
      expect.arrayContaining([
        'delegate',
        'subagent',
        'shared_note',
        'shared_task',
        'shared_board',
      ]),
    )

    const stored = () =>
      (
        chatDatabase().prepare('select tool_names from sessions where id = ?').get(id) as {
          tool_names: string
        }
      ).tool_names
    const frozen = JSON.parse(stored()) as string[]

    expect(frozen).not.toContain('delegate')
    expect(frozen).not.toContain('subagent')
    expect(frozen).not.toContain('shared_note')
    expect(frozen).not.toContain('shared_task')
    expect(frozen).not.toContain('shared_board')

    h.scripts.push(
      toolScript({
        id: 'call-worker',
        name: 'delegate',
        arguments: { agent: 'worker', prompt: 'fix auth' },
      }),
    )
    h.scripts.push(textStream('Worker finished'))
    h.scripts.push(textStream('Done via worker'))
    await invoke('chat:send', id, 'fix the auth bug', [], undefined, undefined, [
      { agentId: 'worker', name: 'Worker' },
    ])
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'Done via worker'
    })

    expect(h.toolCalls[1]?.exclude).not.toContain('delegate')
    expect(h.toolCalls[1]?.exclude).not.toContain('shared_note')
    expect(h.toolCalls[1]?.exclude).not.toContain('shared_task')
    expect(h.toolCalls[1]?.exclude).not.toContain('shared_board')
    expect(h.toolCalls[1]?.exclude).toContain('todo_list')
    expect(JSON.parse(stored())).toEqual(frozen)

    const sent = h.contexts.at(-1) as {
      messages: { role: string; toolsAdded?: { name: string }[] }[]
    }
    const addedNames = sent.messages
      .filter((message) => message.role === 'system')
      .flatMap((message) => (message.toolsAdded ?? []).map((tool) => tool.name))

    expect(addedNames).toEqual(
      expect.arrayContaining([
        'delegate',
        'subagent',
        'shared_note',
        'shared_task',
        'shared_board',
      ]),
    )
    expect(JSON.stringify(sent.messages)).toContain('<mentioned-agents>')
    expect(JSON.stringify(sent.messages)).toContain('Shared workspace tools are available')

    const children = (await invoke('chat:listSubagents', id)) as { agentId: string }[]

    expect(children).toHaveLength(1)
    expect(children[0]?.agentId).toBe('worker')

    await waitFor(async () => {
      const board = listLatestSharedBoard(id, 500)

      return (
        board.some((entry) => entry.kind === 'dispatch' && entry.targetAgentId === 'worker') &&
        board.some((entry) => entry.authorAgentId === 'worker' && entry.kind === 'result')
      )
    })

    await invoke('chat:saveSharedNote', id, 'constraints.md', 'Do not touch auth')
    expect(await invoke('chat:sharedNotes', id)).toHaveLength(1)

    const { task } = createSharedTask(id, {
      title: 'Fix auth bug',
      owner: 'worker',
      files: ['src/auth.ts'],
    })
    expect(task).toMatchObject({ id: 1, status: 'pending' })

    const { task: updated } = updateSharedTask(id, task.id, {
      status: 'done',
    })
    expect(updated).toMatchObject({ id: 1, status: 'done' })
    expect(await invoke('chat:sharedTasks', id)).toHaveLength(1)

    expect(deleteSharedTask(id, task.id)).toBe(true)
    expect(await invoke('chat:sharedTasks', id)).toEqual([])
  })

  it('notifies the parent session automatically when a failed background child is retried', async () => {
    const id = nextSessionId()
    let leaderTurns = 0
    let workerTurns = 0
    let sawRecovered = false

    const contextText = (context: unknown) => {
      const messages =
        (context as { messages?: { role?: string; content?: unknown }[] })?.messages ?? []

      return messages
        .map((message) => {
          if (typeof message.content === 'string') {
            return message.content
          }

          if (Array.isArray(message.content)) {
            return message.content
              .map((block) =>
                block && typeof block === 'object' && 'text' in block ? String(block.text) : '',
              )
              .join('\n')
          }

          return ''
        })
        .join('\n')
    }

    h.scriptFor = (options, context) => {
      if (options.sessionId === id) {
        leaderTurns += 1

        if (leaderTurns === 1) {
          return toolScript({
            id: 'call-bg-worker-retry',
            name: 'delegate',
            arguments: {
              agent: 'worker',
              prompt: 'Implement retry target',
              title: 'Retry worker',
              background: true,
            },
          })()
        }

        if (leaderTurns === 2) {
          return textStream('Worker started in background.')()
        }

        if (contextText(context).includes('Recovered worker result.')) {
          sawRecovered = true
          return textStream('Updated synthesis with recovered worker.')()
        }

        return textStream('Worker failed; awaiting retry.')()
      }

      workerTurns += 1

      if (workerTurns === 1) {
        return {
          async *[Symbol.asyncIterator]() {
            yield {
              type: 'done',
              message: {
                ...replyMessage(''),
                stopReason: 'error',
                errorMessage: 'rate limit exceeded',
              },
            }
          },
          result: async () => ({
            ...replyMessage(''),
            stopReason: 'error',
            errorMessage: 'rate limit exceeded',
          }),
        }
      }

      return textStream('Recovered worker result.')()
    }

    await startSession(id, 'Run background worker', 'dev-team')

    await waitFor(async () => {
      const state = await stateOf(id)

      return (
        !isBusy(id) &&
        state?.session.messages.some((m) => m.content === 'Worker failed; awaiting retry.') === true
      )
    })

    const subagents = (await invoke('chat:listSubagents', id)) as {
      id: string
      agentId: string
      running: boolean
      runStatus: string | null
    }[]

    expect(subagents).toHaveLength(1)
    expect(subagents[0]).toMatchObject({ agentId: 'worker', running: false, runStatus: 'error' })

    const childId = subagents[0]!.id

    await invoke('chat:continueReply', childId)

    await waitFor(async () => {
      const state = await stateOf(id)

      return (
        !isBusy(childId) &&
        !isBusy(id) &&
        state?.session.messages.some(
          (m) => m.content === 'Updated synthesis with recovered worker.',
        ) === true
      )
    })

    expect(sawRecovered).toBe(true)

    const board = listLatestSharedBoard(id, 50)
    expect(
      board.some(
        (entry) =>
          entry.authorAgentId === 'worker' &&
          entry.kind === 'result' &&
          entry.body.includes('Recovered worker result.'),
      ),
    ).toBe(true)
  })

  it('unlocks delegation for a steered mention mid-run', async () => {
    const id = nextSessionId()
    const gate = deferred()
    let toolStarted = false

    h.slowRun = async () => {
      toolStarted = true
      await gate.promise

      return { content: [{ type: 'text', text: 'slow ok' }] }
    }
    h.scripts.push(toolScript({ id: 'call-slow', name: 'slow', arguments: {} }))
    h.scripts.push(
      toolScript({
        id: 'call-steer-explore',
        name: 'delegate',
        arguments: { agent: 'explore', prompt: 'scan' },
      }),
    )
    h.scripts.push(textStream('Found via explore'))
    h.scripts.push(textStream('Steer complete'))

    await startSession(id, 'work')
    await waitFor(() => toolStarted)
    expect(
      await invoke('chat:steer', id, 'also check the widget', [], undefined, undefined, [
        { agentId: 'explore', name: 'Explore' },
      ]),
    ).toBe(true)

    gate.resolve()
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'Steer complete'
    })

    const steered = h.contexts[1] as {
      messages: { role: string; toolsAdded?: { name: string }[] }[]
    }
    const addedNames = steered.messages
      .filter((message) => message.role === 'system')
      .flatMap((message) => (message.toolsAdded ?? []).map((tool) => tool.name))

    expect(addedNames).toEqual(
      expect.arrayContaining([
        'delegate',
        'subagent',
        'shared_note',
        'shared_task',
        'shared_board',
      ]),
    )
    expect(JSON.stringify(steered.messages)).toContain('<mentioned-agents>')
    expect(JSON.stringify(steered.messages)).toContain('Shared workspace tools are available')

    const children = (await invoke('chat:listSubagents', id)) as { agentId: string }[]

    expect(children).toHaveLength(1)
    expect(children[0]?.agentId).toBe('explore')
  })

  it('runs an out-of-squad mentioned agent as a shared child session', async () => {
    const id = nextSessionId()

    h.scripts.push(
      toolScript({
        id: 'call-writer',
        name: 'delegate',
        arguments: { agent: 'writer', prompt: 'draft notes' },
      }),
    )
    h.scripts.push(textStream('Draft ready'))
    h.scripts.push(textStream('Squad finished'))

    await startSession(id, 'ask writer', 'dev-team', [{ agentId: 'writer', name: 'Writer' }])
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'Squad finished'
    })

    const children = (await invoke('chat:listSubagents', id)) as { id: string; agentId: string }[]

    expect(children).toHaveLength(1)
    expect(children[0]?.agentId).toBe('writer')

    const childState = await stateOf(children[0]!.id)

    expect(childState?.session.squadId).toBeNull()

    const board = listLatestSharedBoard(id, 500)

    expect(board.some((entry) => entry.authorAgentId === 'writer')).toBe(true)
    expect(board.some((entry) => entry.targetAgentId === 'writer')).toBe(true)
  })

  it('emits incremental remove ops on continueReply and regenerate and supports chat:get fromSeq', async () => {
    const id = nextSessionId()

    h.scripts.push(textStream('first answer'))
    await startSession(id, 'explain')
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'first answer'
    })

    const initialReplyId = (await stateOf(id))?.session.messages.at(-1)?.id ?? ''

    markLastReplyStopped(id)
    h.sentEvents.length = 0
    h.scripts.push(textStream(' continued'))
    await invoke('chat:continueReply', id)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && Boolean(state?.session.messages.at(-1)?.content.includes('continued'))
    })

    const continueOps = h.sentEvents
      .filter((entry) => entry.channel === 'chat:event')
      .map(
        (entry) =>
          entry.payload as {
            type: string
            sessionId?: string
            ops?: { op: string; id?: string; message?: { role: string } }[]
          },
      )
      .filter((event) => event.type === 'messages' && event.sessionId === id)
      .flatMap((event) => event.ops ?? [])

    expect(continueOps[0]).toEqual({ op: 'remove', id: initialReplyId })
    expect(continueOps.some((op) => op.op === 'reset')).toBe(false)
    expect(continueOps.some((op) => op.op === 'append' && op.message?.role === 'user')).toBe(false)

    h.sentEvents.length = 0
    h.scripts.push(textStream('regenerated answer'))
    await invoke('chat:regenerate', id)
    await waitFor(async () => {
      const state = await stateOf(id)

      return !isBusy(id) && state?.session.messages.at(-1)?.content === 'regenerated answer'
    })

    const regenerateOps = h.sentEvents
      .filter((entry) => entry.channel === 'chat:event')
      .map(
        (entry) =>
          entry.payload as {
            type: string
            sessionId?: string
            ops?: { op: string; id?: string }[]
          },
      )
      .filter((event) => event.type === 'messages' && event.sessionId === id)
      .flatMap((event) => event.ops ?? [])

    expect(regenerateOps[0]).toEqual({ op: 'remove', id: initialReplyId })
    expect(regenerateOps.some((op) => op.op === 'reset')).toBe(false)

    const { chatHistoryPageChars, messageMetaOf } = await import('../../shared/chat/chat.js')
    const insert = chatDatabase().prepare(
      `insert into messages (id, session_id, seq, role, created_at, parts, shown_len, toc_preview, image_count, tool_call_count)
       values (?, ?, ?, 'user', ?, ?, ?, ?, ?, ?)`,
    )
    const bigParts = [
      { id: 'big-text', type: 'text' as const, text: 'x'.repeat(chatHistoryPageChars + 10) },
    ]
    const bigMeta = messageMetaOf('user', bigParts)
    const big = JSON.stringify(bigParts)

    insert.run(
      '33333333-3333-4333-8333-333333333301',
      id,
      3,
      new Date().toISOString(),
      big,
      bigMeta.shownLen,
      bigMeta.tocPreview,
      bigMeta.imageCount,
      bigMeta.toolCallCount,
    )
    insert.run(
      '33333333-3333-4333-8333-333333333302',
      id,
      4,
      new Date().toISOString(),
      big,
      bigMeta.shownLen,
      bigMeta.tocPreview,
      bigMeta.imageCount,
      bigMeta.toolCallCount,
    )

    const paged = (await invoke('chat:get', id)) as ChatSessionState
    expect(paged.session.messages.map((message) => message.seq)).toEqual([4])
    expect(paged.session.history.hasEarlier).toBe(true)

    const kept = (await invoke('chat:get', id, 1)) as ChatSessionState
    expect(kept.session.messages.map((message) => message.seq)).toEqual([1, 2, 3, 4])
    expect(kept.session.history.hasEarlier).toBe(false)
  })

  it('aggregates delegated squad worker file changes onto the root reply with child checkpoint provenance', async () => {
    const id = nextSessionId()
    const targetFile = join(h.home, 'worker-edited.txt')
    writeFileSync(targetFile, 'line 1\nline 2\n', 'utf8')

    h.extraTools.push({
      name: 'write',
      description: '',
      parameters: {},
      execute: async (_callId: unknown, args: unknown) => {
        const { path, content } = args as { path: string; content: string }
        writeFileSync(path, content, 'utf8')

        return { content: [{ type: 'text', text: 'written' }] }
      },
    })

    let leaderCalls = 0
    let workerCalls = 0

    h.scriptFor = (options) => {
      if (options.sessionId === id) {
        leaderCalls += 1

        if (leaderCalls === 1) {
          return toolScript({
            id: 'call-delegate-worker',
            name: 'delegate',
            arguments: { agent: 'worker', prompt: `Update ${targetFile}`, background: false },
          })()
        }

        return textStream('Worker finished editing the file.')()
      }

      workerCalls += 1

      if (workerCalls === 1) {
        return toolScript({
          id: 'call-worker-write',
          name: 'write',
          arguments: { path: targetFile, content: 'line 1\nline 2 updated\nline 3\n' },
        })()
      }

      return textStream('Updated the file.')()
    }

    await startSession(id, 'Update the file with the squad', 'dev-team')

    await waitFor(async () => {
      const children = (await invoke('chat:listSubagents', id)) as {
        id: string
        agentId: string
      }[]
      const spawnedWorker = children.find((child) => child.agentId === 'worker')

      if (!spawnedWorker) {
        return false
      }

      const workerState = await stateOf(spawnedWorker.id)

      if (workerState?.approval?.requestId) {
        await invoke('chat:answerApproval', workerState.approval.requestId, 'approved', false)
      }

      const state = await stateOf(id)

      return (
        !isBusy(id) &&
        state?.session.messages.at(-1)?.content === 'Worker finished editing the file.'
      )
    })

    const children = (await invoke('chat:listSubagents', id)) as {
      id: string
      agentId: string
    }[]
    const worker = children.find((child) => child.agentId === 'worker')

    expect(worker).toBeDefined()

    const rootState = (await stateOf(id))!
    const changesPart = rootState.session.messages
      .flatMap((message) => message.parts ?? [])
      .find((part) => part.type === 'changes')

    expect(changesPart).toMatchObject({
      type: 'changes',
      files: [
        {
          path: targetFile,
          status: 'modified',
          added: 2,
          removed: 1,
          sessionId: worker!.id,
          seq: 1,
        },
      ],
    })

    const before = (await invoke('chat:turnBefore', worker!.id, 1, targetFile)) as {
      before: string | null
      changedLater: boolean
    } | null

    expect(before).toEqual({
      before: 'line 1\nline 2\n',
      changedLater: false,
    })
  })
})
