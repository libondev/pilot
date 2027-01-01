import type { ChatFileChange, ChatPart, ChatSession } from '../../shared/chat/chat.js'
import type { FinishTurnInput } from './chat-finish.js'
import type { ReplyWriter } from './chat-reply.js'
import type { ChatRun } from './chat-runtime.js'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { AppError } from '../../shared/core/app-error.js'

const mocks = vi.hoisted(() => ({
  finishRun: vi.fn(),
  saveReplyParts: vi.fn(),
  readChatSession: vi.fn((..._args: unknown[]) => undefined),
  appendedTranscript: vi.fn((..._args: unknown[]) => 'encoded-transcript'),
  commitTurn: vi.fn(async (..._args: unknown[]): Promise<ChatFileChange[]> => []),
  dispatch: vi.fn(async (..._args: unknown[]) => ({
    results: [],
    additionalContext: [],
    notices: [],
  })),
  emitHookEvent: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
}))

vi.mock('../../shared/chat/chat-store.js', () => ({
  finishRun: (...args: unknown[]) => mocks.finishRun(...args),
  saveReplyParts: (...args: unknown[]) => mocks.saveReplyParts(...args),
  readChatSession: (...args: unknown[]) => mocks.readChatSession(...args),
}))
vi.mock('./chat-transcript.js', () => ({
  appendedTranscript: (...args: unknown[]) => mocks.appendedTranscript(...args),
}))
vi.mock('./checkpoints.js', () => ({
  checkpointWindow: 100,
  commitTurn: (...args: unknown[]) => mocks.commitTurn(...args),
}))
vi.mock('./hooks/dispatch.js', () => ({
  dispatch: (...args: unknown[]) => mocks.dispatch(...args),
}))
vi.mock('./hooks/emit.js', () => ({
  emitHookEvent: (...args: unknown[]) => mocks.emitHookEvent(...args),
}))
vi.mock('./log.js', () => ({
  logError: (...args: unknown[]) => mocks.logError(...args),
  logWarn: (...args: unknown[]) => mocks.logWarn(...args),
}))
vi.mock('./chat-instance.js', () => ({ instanceId: () => 'test-instance' }))
vi.mock('./chat-usage.js', () => ({ replyUsageOf: () => undefined }))
vi.mock('./provider-fetch.js', () => ({ lastProviderFailure: () => undefined }))

const { finishTurn } = await import('./chat-finish.js')

const session = {
  id: 'session-1',
  model: { providerId: 'test', modelId: 'm' },
} as ChatSession

const assistant = (overrides: Partial<AssistantMessage> = {}): AssistantMessage =>
  ({
    role: 'assistant',
    content: [{ type: 'text', text: 'answer' }],
    stopReason: 'stop',
    usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 },
    timestamp: 0,
    ...overrides,
  }) as AssistantMessage

const makeInput = (overrides: Partial<FinishTurnInput> = {}) => {
  const run = { controller: new AbortController(), parts: [], hookContext: [] } as ChatRun
  let parts: ChatPart[] = []
  const reply = {
    text: () => 'answer',
    parts: () => parts,
    setParts: (next: ChatPart[]) => {
      parts = next
    },
    commit: (folded: { parts: ChatPart[] }) => {
      parts = folded.parts

      return folded
    },
  } as unknown as ReplyWriter
  const settle = vi.fn()
  const input: FinishTurnInput = {
    session,
    runId: 'run-1',
    run,
    signal: run.controller.signal,
    providerId: 'test',
    final: assistant(),
    finalRecorded: false,
    reply,
    closed: [],
    sent: [],
    earlierTranscript: null,
    turn: null,
    durationMs: 42,
    ttftMs: undefined,
    measuredFinal: undefined,
    totals: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, requests: [] },
    fixedPromptTokens: undefined,
    requests: 0,
    detail: undefined,
    limitStop: undefined,
    droppedImages: 0,
    hookCtx: () => ({}) as ReturnType<FinishTurnInput['hookCtx']>,
    isViewed: () => false,
    settle,
    ...overrides,
  }

  return { input, settle, reply, run, getParts: () => parts }
}

beforeEach(() => {
  mocks.finishRun.mockReset()
  mocks.saveReplyParts.mockReset()
  mocks.readChatSession.mockReset().mockReturnValue(undefined)
  mocks.appendedTranscript.mockReset().mockReturnValue('encoded-transcript')
  mocks.commitTurn.mockReset().mockResolvedValue([])
  mocks.dispatch.mockReset().mockResolvedValue({ results: [], additionalContext: [], notices: [] })
  mocks.emitHookEvent.mockReset()
  mocks.logError.mockReset()
  mocks.logWarn.mockReset()
})

describe('finishing a turn', () => {
  it('stores a provider failure as an error outcome and emits StopFailure', async () => {
    const { input, settle } = makeInput({
      final: assistant({
        content: [],
        stopReason: 'error',
        errorMessage: 'rate limited',
      }),
    })

    const result = await finishTurn(input)

    expect(result.outcome).toBe('error')
    expect(result.error).toBeUndefined()
    expect(mocks.emitHookEvent).toHaveBeenCalledWith(
      'StopFailure',
      expect.objectContaining({ message: 'rate limited' }),
      expect.anything(),
    )
    expect(mocks.finishRun).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'error', error: 'rate limited' }),
    )
    expect(settle).toHaveBeenCalledWith(session, input.run, 'error', undefined)
  })

  it('marks a reply cut at the output token limit as truncated', async () => {
    const { input } = makeInput({ final: assistant({ stopReason: 'length' }) })

    const result = await finishTurn(input)

    expect(result.outcome).toBe('done')
    expect(mocks.finishRun).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'done', truncated: true }),
    )
  })

  it('turns a failed reply write into chat.replyNotSaved and reports it to settle', async () => {
    mocks.finishRun.mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    const { input, settle } = makeInput()

    const result = await finishTurn(input)

    expect(result.outcome).toBe('done')
    expect(result.error).toBe(new AppError('chat.replyNotSaved').message)
    expect(mocks.logError).toHaveBeenCalledWith(
      'chat',
      'failed to store the finished reply',
      expect.any(Error),
    )
    expect(settle).toHaveBeenCalledWith(session, input.run, 'error', result.error)
  })

  it('keeps the turn finished when writing the checkpoint fails', async () => {
    mocks.commitTurn.mockRejectedValueOnce(new Error('checkpoint down'))
    const { input, settle } = makeInput()

    const result = await finishTurn(input)

    expect(result.outcome).toBe('done')
    expect(result.error).toBeUndefined()
    expect(mocks.logError).toHaveBeenCalledWith(
      'chat',
      'failed to store the checkpoint',
      expect.any(Error),
    )
    expect(mocks.saveReplyParts).not.toHaveBeenCalled()
    expect(settle).toHaveBeenCalledWith(session, input.run, 'done', undefined)
  })

  it('writes the changed files as a changes part on the reply', async () => {
    const changed: ChatFileChange[] = [
      { path: 'src/app.ts', status: 'modified', added: 2, removed: 1 },
    ]
    mocks.commitTurn.mockResolvedValueOnce(changed)
    const { input, getParts } = makeInput({
      turn: { sessionId: 'session-1', seq: 7, files: new Map(), touched: new Map() } as never,
    })

    await finishTurn(input)

    expect(getParts()).toEqual([{ id: 'changes', type: 'changes', seq: 7, files: changed }])
    expect(mocks.saveReplyParts).toHaveBeenCalledWith('run-1', getParts())
  })

  it('writes child changes when direct commitTurn is empty', async () => {
    const childChanged: ChatFileChange[] = [
      {
        path: 'src/worker.ts',
        status: 'created',
        added: 10,
        removed: 0,
        sessionId: 'child-1',
        seq: 1,
      },
    ]
    const { input, getParts } = makeInput({
      turn: { sessionId: 'session-1', seq: 3, files: new Map(), touched: new Map() } as never,
      takeChildChanges: () => childChanged,
    })

    await finishTurn(input)

    expect(getParts()).toEqual([{ id: 'changes', type: 'changes', seq: 3, files: childChanged }])
    expect(mocks.saveReplyParts).toHaveBeenCalledWith('run-1', getParts())
  })

  it('keeps the earliest checkpoint provenance and sums counts when merging direct and child changes', async () => {
    mocks.commitTurn.mockResolvedValueOnce([
      { path: 'src/shared.ts', status: 'modified', added: 2, removed: 1 },
    ])
    const { input, getParts } = makeInput({
      turn: { sessionId: 'session-1', seq: 5, files: new Map(), touched: new Map() } as never,
      takeChildChanges: () => [
        {
          path: 'src/shared.ts',
          status: 'modified',
          added: 4,
          removed: 2,
          sessionId: 'child-1',
          seq: 1,
        },
        {
          path: 'src/child-only.ts',
          status: 'created',
          added: 5,
          removed: 0,
          sessionId: 'child-1',
          seq: 1,
        },
      ],
    })

    await finishTurn(input)

    expect(getParts()).toEqual([
      {
        id: 'changes',
        type: 'changes',
        seq: 5,
        files: [
          { path: 'src/shared.ts', status: 'modified', added: 6, removed: 3 },
          {
            path: 'src/child-only.ts',
            status: 'created',
            added: 5,
            removed: 0,
            sessionId: 'child-1',
            seq: 1,
          },
        ],
      },
    ])

    mocks.commitTurn.mockResolvedValueOnce([])
    const second = makeInput({
      turn: { sessionId: 'session-1', seq: 6, files: new Map(), touched: new Map() } as never,
      takeChildChanges: () => [
        {
          path: 'src/a.ts',
          status: 'modified',
          added: 1,
          removed: 0,
          sessionId: 'child-first',
          seq: 1,
        },
        {
          path: 'src/a.ts',
          status: 'modified',
          added: 3,
          removed: 1,
          sessionId: 'child-second',
          seq: 2,
        },
      ],
    })

    await finishTurn(second.input)

    expect(second.getParts()).toEqual([
      {
        id: 'changes',
        type: 'changes',
        seq: 6,
        files: [
          {
            path: 'src/a.ts',
            status: 'modified',
            added: 4,
            removed: 1,
            sessionId: 'child-first',
            seq: 1,
          },
        ],
      },
    ])
  })

  it('closes an unanswered tool call with a placeholder result in the transcript', async () => {
    const closed: ChatPart[] = [
      { id: 'call-1', type: 'tool', name: 'bash', input: '{}', output: 'oops', isError: true },
    ]
    const { input } = makeInput({ closed })

    await finishTurn(input)

    const entries = mocks.appendedTranscript.mock.calls[0]?.[1] as unknown as {
      message: { role: string; toolCallId?: string; isError?: boolean }
    }[]
    expect(entries.map((entry) => entry.message)).toEqual([
      expect.objectContaining({ role: 'assistant' }),
      expect.objectContaining({
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'bash',
        isError: true,
      }),
    ])
  })
})
