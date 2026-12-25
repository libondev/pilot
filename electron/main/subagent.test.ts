import type { ApprovalVerdict } from './chat-approval.js'
import type {
  Api,
  AssistantMessage,
  Context,
  Message,
  Model,
  Models,
  ToolCall,
  ToolChoice,
} from '@earendil-works/pi-ai'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { createModelRuntime } from '../../shared/providers/model-runtime.js'
import { maxSubagentToolResultChars } from './chat-prune.js'
import { runExplore, runWorker } from './subagent.js'

const bigOutput = `${'a'.repeat(12_000)}MIDDLE${'z'.repeat(12_000)}`

const reviewMock = vi.fn<() => ApprovalVerdict>(() => ({
  action: 'allow',
  reason: 'default',
  scope: null,
  command: [],
}))
const logWarnMock = vi.fn()
const dispatchMock = vi.fn<
  (
    event: string,
    input: unknown,
    ctx: unknown,
  ) => Promise<{
    results: unknown[]
    additionalContext: string[]
    notices: unknown[]
    blockReason?: string
  }>
>()
const readExecuteMock = vi.fn<
  (
    id: string,
    args: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: { type: 'text'; text: string }[]; details: Record<string, unknown> }>
>(async () => ({
  content: [{ type: 'text', text: bigOutput }],
  details: {},
}))

vi.mock('./instructions.js', () => ({
  instructionFiles: () => [],
}))

vi.mock('./chat-approval.js', () => ({
  reviewToolCall: () => reviewMock(),
}))

vi.mock('./log.js', () => ({
  logWarn: (...args: unknown[]) => logWarnMock(...args),
}))

vi.mock('./hooks/dispatch.js', () => ({
  dispatch: (event: string, input: unknown, ctx: unknown) => dispatchMock(event, input, ctx),
}))

vi.mock('./tools/index.js', () => ({
  resolveTools: (_host: unknown, options?: { only?: readonly string[] }) => {
    const readTool = {
      name: 'read',
      label: 'read',
      description: 'Read a file',
      parameters: { type: 'object', properties: {} },
      execute: (id: string, args: unknown, signal?: AbortSignal) =>
        readExecuteMock(id, args, signal),
    }
    const editTool = {
      name: 'edit',
      label: 'edit',
      description: 'Edit a file',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: [{ type: 'text', text: 'edited' }], details: {} }),
    }
    const all = [readTool, editTool]
    const tools = options?.only ? all.filter((tool) => options.only?.includes(tool.name)) : all

    return {
      tools,
      additions: [],
      deferred: [],
      unavailable: [],
      guidelines: [],
      names: tools.map((tool) => tool.name),
      available: new Map(tools.map((tool) => [tool.name, tool])),
      disabled: new Set(),
    }
  },
}))

const model = {
  id: 'gpt-5',
  name: 'gpt-5',
  api: 'openai-completions',
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: false,
  contextWindow: 200_000,
  maxTokens: 4096,
} as unknown as Model<Api>

const baseUsage = {
  input: 1000,
  output: 50,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 1050,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

const toolCallsMessage = (calls: ToolCall[]): AssistantMessage => ({
  role: 'assistant',
  content: calls,
  api: 'openai-completions',
  provider: 'openai',
  model: model.id,
  usage: baseUsage,
  stopReason: 'toolUse',
  timestamp: 0,
})

const toolCallMessage = (
  id: string,
  name = 'read',
  args: ToolCall['arguments'] = { path: 'a.ts' },
) => toolCallsMessage([{ type: 'toolCall', id, name, arguments: args }])

const finalMessage = (
  text: string,
  stopReason: AssistantMessage['stopReason'] = 'stop',
): AssistantMessage => ({
  role: 'assistant',
  content: text ? [{ type: 'text', text }] : [],
  api: 'openai-completions',
  provider: 'openai',
  model: model.id,
  usage: {
    input: 2000,
    output: 50,
    cacheRead: 1500,
    cacheWrite: 0,
    totalTokens: 2050,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason,
  timestamp: 0,
})

const streamOf = (message: AssistantMessage) => ({
  async *[Symbol.asyncIterator]() {
    for (const block of message.content) {
      if (block.type === 'toolCall') {
        yield { type: 'toolcall_end', toolCall: block }
      }
    }

    yield { type: 'done', message }
  },
  result: async () => message,
})

const savedLimits = { limitsEnabled: true, maxRounds: 12, maxCalls: 24, maxExtensions: 0 }

const baseHost = (roots = [{ label: 'repo', path: '/repo', connectionId: 'local' }]) => ({
  cwd: roots[0].path,
  resolvePath: (path: string) => ({ path, location: { connectionId: 'local', path }, note: null }),
  roots,
  notify: () => undefined,
  ask: async () => ({}),
  setTodos: () => undefined,
})

beforeEach(() => {
  reviewMock.mockReset()
  reviewMock.mockReturnValue({ action: 'allow', reason: 'default', scope: null, command: [] })
  logWarnMock.mockReset()
  dispatchMock.mockReset()
  dispatchMock.mockResolvedValue({ results: [], additionalContext: [], notices: [] })
  readExecuteMock.mockReset()
  readExecuteMock.mockImplementation(async () => ({
    content: [{ type: 'text', text: bigOutput }],
    details: {},
  }))
})

describe('subagent prompt stability and execution', () => {
  it('caps each tool result once on arrival and never re-trims earlier results while under budget', async () => {
    const snapshots: Message[][] = []
    let turn = 0

    const models = {
      getProvider: () => undefined,
      streamSimple: (_model: Model<Api>, context: Context) => {
        snapshots.push(structuredClone(context.messages))
        turn += 1
        const message = turn <= 3 ? toolCallMessage(`call-${turn}`) : finalMessage('All found.')

        return streamOf(message)
      },
    } as unknown as Models

    const result = await runExplore({
      prompt: 'find it',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(result.text).toBe('All found.')
    expect(result.steps).toBe(4)
    expect(result.requests).toHaveLength(4)
    expect(result.requests[0].model).toEqual({ providerId: 'openai', modelId: 'gpt-5' })
    expect(snapshots).toHaveLength(4)

    // Tool result from step 1 appears in step 2, 3, and 4 byte-identical (prefix cache stays intact)
    const firstResultInStep2 = snapshots[1].find((m) => m.role === 'toolResult')
    const firstResultInStep4 = snapshots[3].find((m) => m.role === 'toolResult')

    expect(firstResultInStep2).toEqual(firstResultInStep4)

    const text =
      firstResultInStep2?.role === 'toolResult' && firstResultInStep2.content[0]?.type === 'text'
        ? firstResultInStep2.content[0].text
        : ''

    expect(text).toContain('characters omitted from the middle of this output')
    expect(text).not.toContain('MIDDLE')
    expect(text.length).toBeLessThan(maxSubagentToolResultChars + 500)
  })

  it('runs a toolChoice=none wrap-up turn when hitting the saved step limit instead of discarding findings', async () => {
    const limits = { ...savedLimits, maxRounds: 3 }
    const choices: (ToolChoice | undefined)[] = []
    const contexts: Context[] = []
    let turn = 0

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        _model: Model<Api>,
        context: Context,
        options?: { toolChoice?: ToolChoice },
      ) => {
        contexts.push(structuredClone(context))
        choices.push(options?.toolChoice)
        turn += 1

        if (turn <= limits.maxRounds) {
          return streamOf(toolCallMessage(`call-${turn}`))
        }

        return streamOf(finalMessage('Synthesized after max steps.'))
      },
    } as unknown as Models

    const result = await runExplore({
      prompt: 'deep search',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(result.text).toBe('Synthesized after max steps.')
    expect(result.steps).toBe(limits.maxRounds + 1)
    expect(choices.at(-1)).toBe('none')

    // Wrap-up attaches its reminder to the last toolResult rather than adding a consecutive user turn
    const wrapUpMessages = contexts.at(-1)?.messages ?? []
    const lastMessage = wrapUpMessages.at(-1)

    expect(lastMessage?.role).toBe('toolResult')
    expect(
      lastMessage?.role === 'toolResult' && lastMessage.content[0]?.type === 'text'
        ? lastMessage.content[0].text
        : '',
    ).toContain('<system-reminder>')
    // Prefix cache: step 1 tool result stays byte-identical on the wrap-up request
    expect(contexts[1].messages.find((m) => m.role === 'toolResult')).toEqual(
      wrapUpMessages.find((m) => m.role === 'toolResult'),
    )
  })

  it('enforces maxToolCalls across steps and immediately wraps up when exhausted', async () => {
    const choices: (ToolChoice | undefined)[] = []
    const contexts: Context[] = []
    let turn = 0

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        _model: Model<Api>,
        context: Context,
        options?: { toolChoice?: ToolChoice },
      ) => {
        contexts.push(structuredClone(context))
        choices.push(options?.toolChoice)
        turn += 1

        if (options?.toolChoice === 'none') {
          return streamOf(finalMessage('Wrapped up at tool cap.'))
        }

        const batch: ToolCall[] = Array.from({ length: 5 }, (_, idx) => ({
          type: 'toolCall',
          id: `call-${turn}-${idx}`,
          name: 'read',
          arguments: { path: `file-${turn}-${idx}.ts` },
        }))

        return streamOf(toolCallsMessage(batch))
      },
    } as unknown as Models

    const result = await runExplore({
      prompt: 'read many files',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    // 5 calls/step hits maxCalls (24) on step 5, then 1 wrap-up turn -> 6 steps total
    expect(readExecuteMock).toHaveBeenCalledTimes(savedLimits.maxCalls)
    expect(result.steps).toBe(6)
    expect(choices.at(-1)).toBe('none')
    expect(result.text).toBe('Wrapped up at tool cap.')

    // The 25th call in step 5 got a budget error result so the transcript stays balanced
    const step5Results = (contexts.at(-1)?.messages ?? []).filter((m) => m.role === 'toolResult')
    const overflowResult = step5Results.at(-1)

    expect(overflowResult?.role === 'toolResult' ? overflowResult.isError : false).toBe(true)
  })

  it('runs past the old fixed caps when the saved tool budget is turned off', async () => {
    let turn = 0
    const choices: (ToolChoice | undefined)[] = []
    const models = {
      getProvider: () => undefined,
      streamSimple: (
        _model: Model<Api>,
        _context: Context,
        options?: { toolChoice?: ToolChoice },
      ) => {
        choices.push(options?.toolChoice)
        turn += 1

        if (turn <= 15) {
          return streamOf(
            toolCallsMessage([
              { type: 'toolCall', id: `call-${turn}-a`, name: 'read', arguments: { path: 'a.ts' } },
              { type: 'toolCall', id: `call-${turn}-b`, name: 'read', arguments: { path: 'b.ts' } },
            ]),
          )
        }

        return streamOf(finalMessage('Finished without caps.'))
      },
    } as unknown as Models

    const result = await runExplore({
      prompt: 'read everything',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: { ...savedLimits, limitsEnabled: false },
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(readExecuteMock).toHaveBeenCalledTimes(30)
    expect(result.steps).toBe(16)
    expect(result.text).toBe('Finished without caps.')
    expect(choices).not.toContain('none')
  })

  it('recovers from an empty length-truncated turn with a wrap-up call, and reports a specific fallback if still empty', async () => {
    let attempt = 0
    const models = {
      getProvider: () => undefined,
      streamSimple: () => {
        attempt += 1

        return streamOf(finalMessage('', 'length'))
      },
    } as unknown as Models

    const result = await runExplore({
      prompt: 'summarize',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(attempt).toBe(2)
    expect(result.text).toBe(
      'The sub-agent hit the model output token limit before producing a conclusion.',
    )
    expect(logWarnMock).toHaveBeenCalledWith(
      'subagent',
      'sub-agent finished without a conclusion',
      expect.objectContaining({ stopReason: 'length', wrapUpReason: 'length' }),
    )
  })

  it('reports abort cleanly without running wrap-up when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    const streamSimple = vi.fn()
    const models = { getProvider: () => undefined, streamSimple } as unknown as Models

    const result = await runExplore({
      prompt: 'aborted',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: controller.signal,
      skipHooks: true,
    })

    expect(streamSimple).not.toHaveBeenCalled()
    expect(result.text).toBe('The sub-agent was stopped before producing a conclusion.')
    expect(logWarnMock).not.toHaveBeenCalled()
  })

  it('allows read-only tools when approval mode is ask (guarded) but blocks explicit deny rules', async () => {
    reviewMock
      .mockReturnValueOnce({ action: 'ask', reason: 'guarded', scope: null, command: [] })
      .mockReturnValueOnce({ action: 'deny', reason: 'default', scope: null, command: [] })

    let seenResults: Message[] = []
    let turn = 0
    const models = {
      getProvider: () => undefined,
      streamSimple: (_model: Model<Api>, context: Context) => {
        turn += 1

        if (turn === 1) {
          return streamOf(
            toolCallsMessage([
              { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'ok.ts' } },
              { type: 'toolCall', id: 'c2', name: 'read', arguments: { path: 'denied.ts' } },
            ]),
          )
        }

        seenResults = context.messages.filter((m) => m.role === 'toolResult')

        return streamOf(finalMessage('Done.'))
      },
    } as unknown as Models

    const result = await runExplore({
      prompt: 'check files',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(result.text).toBe('Done.')
    expect(readExecuteMock).toHaveBeenCalledTimes(1)
    expect(seenResults).toHaveLength(2)
    expect(seenResults[0].role === 'toolResult' ? seenResults[0].isError : true).toBe(false)
    expect(seenResults[1].role === 'toolResult' ? seenResults[1].isError : false).toBe(true)
  })

  it('includes multi-root workspace hints and environment info in the system prompt', async () => {
    let systemPrompt = ''
    const models = {
      getProvider: () => undefined,
      streamSimple: (_model: Model<Api>, context: Context) => {
        systemPrompt = context.systemPrompt ?? ''

        return streamOf(finalMessage('Found.'))
      },
    } as unknown as Models

    const roots = [
      { label: 'frontend', path: '/ws/frontend', connectionId: 'local' },
      { label: 'backend', path: '/ws/backend', connectionId: 'local' },
    ]

    await runExplore({
      prompt: 'locate api',
      roots,
      host: baseHost(roots),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(systemPrompt).toContain('<environment>')
    expect(systemPrompt).toContain('<workspace>')
    expect(systemPrompt).toContain('frontend: /ws/frontend')
    expect(systemPrompt).toContain('backend: /ws/backend')
  })

  it('keeps samplingParamsByThinkingLevel when passing an explicit reasoning level', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'dashscope',
          name: 'DashScope',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [
            {
              id: 'qwen3-coder',
              contextWindow: 128_000,
              maxTokens: 4096,
              thinkingLevels: ['off', 'low', 'high'],
            },
          ],
        },
      ],
      () => 'test-key',
    )
    const qwen = runtime.getModel('dashscope', 'qwen3-coder')!
    let sentModel: Model<Api> | undefined
    let sentReasoning: string | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        requestModel: Model<Api>,
        _context: Context,
        options?: { reasoning?: string },
      ) => {
        sentModel = requestModel
        sentReasoning = options?.reasoning

        return streamOf(finalMessage('ok'))
      },
    } as unknown as Models

    await runExplore({
      prompt: 'check',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model: qwen,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(sentReasoning).toBe('low')
    expect((sentModel as { compat?: { thinkingFormat?: string } })?.compat?.thinkingFormat).toBe(
      'qwen',
    )
  })

  it('uses a configured thinking level, clamped to what the model declares', async () => {
    const runtime = createModelRuntime(
      [
        {
          id: 'dashscope',
          name: 'DashScope',
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          protocol: 'openai-completions',
          auth: 'api-key',
          models: [
            {
              id: 'qwen3-coder',
              contextWindow: 128_000,
              maxTokens: 4096,
              thinkingLevels: ['off', 'low', 'high'],
            },
          ],
        },
      ],
      () => 'test-key',
    )
    const qwen = runtime.getModel('dashscope', 'qwen3-coder')!
    let sentReasoning: string | undefined

    const models = {
      getProvider: () => undefined,
      streamSimple: (
        _requestModel: Model<Api>,
        _context: Context,
        options?: { reasoning?: string },
      ) => {
        sentReasoning = options?.reasoning

        return streamOf(finalMessage('ok'))
      },
    } as unknown as Models

    await runExplore({
      prompt: 'check',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model: qwen,
      effort: 'max',
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(sentReasoning).toBe('high')
  })

  it('executes a batch concurrently and preserves call order in tool results', async () => {
    let active = 0
    let maxActive = 0

    readExecuteMock.mockImplementation(async (id) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, id === 'c1' ? 30 : 5))
      active -= 1

      return { content: [{ type: 'text', text: `output-${id}` }], details: {} }
    })

    let seenOrder: string[] = []
    let turn = 0
    const models = {
      getProvider: () => undefined,
      streamSimple: (_model: Model<Api>, context: Context) => {
        turn += 1

        if (turn === 1) {
          return streamOf(
            toolCallsMessage([
              { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: '1.ts' } },
              { type: 'toolCall', id: 'c2', name: 'read', arguments: { path: '2.ts' } },
            ]),
          )
        }

        seenOrder = context.messages
          .filter((m) => m.role === 'toolResult')
          .map((m) => (m.role === 'toolResult' ? m.toolCallId : ''))

        return streamOf(finalMessage('Ordered.'))
      },
    } as unknown as Models

    const result = await runExplore({
      prompt: 'parallel reads',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(result.text).toBe('Ordered.')
    expect(maxActive).toBe(2)
    expect(seenOrder).toEqual(['c1', 'c2'])
  })

  it('passes pre-resolved tools to the worker gate with forceApproval on writes', async () => {
    const gatedCalls: { name: string; forceApproval?: boolean; hasTool: boolean }[] = []
    let turn = 0
    const models = {
      getProvider: () => undefined,
      streamSimple: () => {
        turn += 1

        if (turn === 1) {
          return streamOf(toolCallMessage('w1', 'edit', { path: 'src/app.ts' }))
        }

        return streamOf(finalMessage('Updated app.ts.'))
      },
    } as unknown as Models

    const result = await runWorker({
      prompt: 'update app',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
      parentId: 'parent-1',
      callTool: async (call) => {
        gatedCalls.push({
          name: call.name,
          forceApproval: call.forceApproval,
          hasTool: Boolean(call.tool),
        })

        return { output: 'edited', isError: false }
      },
    })

    expect(gatedCalls).toEqual([{ name: 'edit', forceApproval: true, hasTool: true }])
    expect(result.files).toEqual(['src/app.ts'])
    expect(result.text).toContain('Updated app.ts.')
    expect(result.text).toContain('Files changed: src/app.ts')
  })

  it('returns a conclusion longer than 4000 characters intact for explore and worker', async () => {
    const conclusion = `${'a'.repeat(4500)}TAIL-MARKER`
    const models = {
      getProvider: () => undefined,
      streamSimple: () => streamOf(finalMessage(conclusion)),
    } as unknown as Models

    const explored = await runExplore({
      prompt: 'long report',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(explored.text).toBe(conclusion)

    const worked = await runWorker({
      prompt: 'long report',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
      parentId: 'parent-1',
      callTool: async () => ({ output: 'ok', isError: false }),
    })

    expect(worked.text).toContain(conclusion)
    expect(worked.text).not.toContain('[truncated]')
  })

  it('keeps the token-limit note on a long conclusion instead of cutting it', async () => {
    const answer = `${'b'.repeat(4500)}TAIL-MARKER`
    const models = {
      getProvider: () => undefined,
      streamSimple: () => streamOf(finalMessage(answer, 'length')),
    } as unknown as Models

    const result = await runExplore({
      prompt: 'long report',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: true,
    })

    expect(result.text).toBe(`${answer}\n\n[output truncated at token limit]`)
  })

  it('appends SubagentStop feedback after a long conclusion', async () => {
    const conclusion = `${'c'.repeat(4500)}TAIL-MARKER`
    dispatchMock.mockImplementation(async (event) =>
      event === 'SubagentStop'
        ? {
            results: [],
            additionalContext: ['Hook context'],
            notices: [],
            blockReason: 'Hook stop',
          }
        : { results: [], additionalContext: [], notices: [] },
    )
    const models = {
      getProvider: () => undefined,
      streamSimple: () => streamOf(finalMessage(conclusion)),
    } as unknown as Models

    const result = await runExplore({
      prompt: 'long report',
      roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
      host: baseHost(),
      models,
      limits: savedLimits,
      model,
      signal: new AbortController().signal,
      skipHooks: false,
    })

    expect(result.text).toBe(`${conclusion}\n\nHook stop\n\nHook context`)
  })
})
