import type { ChatApprovalPause, ChatImage, ChatNestedCall } from '../../shared/chat/chat.js'
import type { CallGateDeps } from './chat-gate.js'
import type { PlannedCall } from './chat-tools.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { ToolCall } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'
import { emptyOutcome } from '../../shared/hooks/types.js'
import { createCallGate } from './chat-gate.js'
import { createNestedCalls } from './chat-nested.js'
import { createLimiter } from './chat-tools.js'

vi.mock('./log.js', () => ({ logWarn: vi.fn() }))

const editTool = {
  name: 'edit',
  description: '',
  parameters: {},
  execute: async () => ({ content: [] }),
} as unknown as AgentTool<any>

const editCall = {
  type: 'toolCall',
  id: 'call-1',
  name: 'edit',
  arguments: { path: 'src/a.ts' },
} satisfies ToolCall

const makeGate = (overrides: Partial<CallGateDeps> = {}) => {
  const asked: Omit<ChatApprovalPause, 'requestId'>[] = []
  const deps: CallGateDeps = {
    sessionId: 'session',
    roots: [],
    cwd: '/work',
    resolvePath: (path) => ({
      path: path,
      location: { connectionId: 'local', path: path },
      note: null,
    }),
    lookup: (name) => (name === 'edit' ? editTool : undefined),
    isDisabled: () => false,
    hookCtx: (signal) => ({ signal, sessionId: 'session', runId: 'run', cwd: '/work', roots: [] }),
    notifyPause: () => {},
    dispatch: async () => emptyOutcome(),
    review: () => ({
      action: 'allow',
      reason: 'default',
      scope: 'src/a.ts',
      command: ['src/a.ts'],
    }),
    askApproval: async (input) => {
      asked.push(input.pause)

      return 'approved'
    },
    savePermissions: () => {},
    captureBefore: async () => {},
    ...overrides,
  }

  return { gate: createCallGate(deps), asked }
}

const signal = new AbortController().signal

describe('call gate', () => {
  it('asks before a side agent writes, whatever the policy said', async () => {
    const { gate, asked } = makeGate()

    const entry = await gate.clear(editCall, {
      signal,
      parent: { id: 'part-7', tool: 'worker' },
      forceApproval: true,
    })

    expect(entry.output).toBeUndefined()
    expect(asked).toEqual([
      {
        partId: 'part-7',
        tool: 'edit',
        command: ['src/a.ts'],
        reason: 'worker',
        // No rule may grow past this ask: the next worker write asks too
        rememberable: false,
        via: 'worker',
      },
    ])
  })

  it('keeps the ask even when a hook allows the call', async () => {
    const { gate, asked } = makeGate({
      dispatch: async () => ({ ...emptyOutcome(), permissionDecision: 'allow' }),
    })

    await gate.clear(editCall, {
      signal,
      parent: { id: 'part-7', tool: 'worker' },
      forceApproval: true,
    })

    expect(asked).toHaveLength(1)
  })

  it('does not ask when nothing forces approval', async () => {
    const { gate, asked } = makeGate()

    await gate.clear(editCall, { signal })

    expect(asked).toEqual([])
  })

  it('still refuses a call the policy denies', async () => {
    const { gate, asked } = makeGate({
      review: () => ({ action: 'deny', reason: 'outside', scope: null, command: [] }),
    })

    const entry = await gate.clear(editCall, { signal, forceApproval: true })

    expect(entry.refused).toBe(true)
    expect(entry.isError).toBe(true)
    expect(asked).toEqual([])
  })

  it('runs a pre-resolved side-agent tool even when the parent disabled it, while keeping forced approval', async () => {
    const { gate, asked } = makeGate({
      lookup: () => undefined,
      isDisabled: () => true,
    })

    const entry = await gate.clear(editCall, {
      signal,
      parent: { id: 'part-9', tool: 'worker' },
      forceApproval: true,
      tool: editTool,
    })

    expect(entry.refused).toBeUndefined()
    expect(entry.tool).toBe(editTool)
    expect(asked).toHaveLength(1)
  })

  it('short-circuits clear when the signal is already aborted without running hooks or approval', async () => {
    const dispatch = vi.fn(async () => emptyOutcome())
    const { gate, asked } = makeGate({ dispatch })
    const controller = new AbortController()
    controller.abort()

    const entry = await gate.clear(editCall, {
      signal: controller.signal,
      forceApproval: true,
    })

    expect(entry.refused).toBe(true)
    expect(entry.isError).toBe(true)
    expect(dispatch).not.toHaveBeenCalled()
    expect(asked).toEqual([])
  })

  it('forwards parent tool id to PostToolUse hooks and isolates throwing hook dispatch', async () => {
    const seen: Record<string, unknown>[] = []
    const dispatch = vi.fn(async (event: string, input: Record<string, unknown>) => {
      seen.push({ event, ...input })
      if (event === 'PostToolUse') {
        throw new Error('post hook boom')
      }

      return emptyOutcome()
    })
    const { gate } = makeGate({ dispatch: dispatch as CallGateDeps['dispatch'] })
    const entry = await gate.clear(editCall, {
      signal,
      parent: { id: 'parent-42', tool: 'codemode' },
    })

    await expect(gate.run(entry, { signal })).resolves.toBeUndefined()
    const post = seen.find((item) => item.event === 'PostToolUse')
    expect(post?.pilot_parent_tool_use_id).toBe('parent-42')
  })

  it('marks a running call aborted when its tool ignores the stop signal', async () => {
    const stuckTool = {
      name: 'edit',
      description: '',
      parameters: {},
      execute: () => new Promise(() => {}),
    } as unknown as AgentTool<any>
    const { gate } = makeGate({ lookup: () => stuckTool })
    const controller = new AbortController()
    const entry = await gate.clear(editCall, { signal: controller.signal })
    const started = performance.now()
    const running = gate.run(entry, { signal: controller.signal })

    controller.abort()
    await running

    expect(performance.now() - started).toBeLessThan(1000)
    expect(entry.output).toBe('[aborted before the tool returned a result]')
    expect(entry.isError).toBe(true)
  })

  it('notifies onApprovalWait around user approval and anchors multi-level nested calls to the root part', async () => {
    const events: boolean[] = []
    const shown: { parentId: string; call: ChatNestedCall }[] = []
    const asked: Omit<ChatApprovalPause, 'requestId'>[] = []

    let nested!: ReturnType<typeof createNestedCalls>

    const outerTool = {
      name: 'worker',
      description: '',
      parameters: {},
      execute: async (toolCallId: string) => {
        await nested.call({
          parentId: toolCallId,
          parentTool: 'worker',
          name: 'edit',
          args: { path: 'src/a.ts' },
          signal,
          forceApproval: true,
        })

        return { content: [{ type: 'text', text: 'done' }] }
      },
    } as unknown as AgentTool<any>

    const { gate } = makeGate({
      lookup: (name) => {
        if (name === 'worker') {
          return outerTool
        }

        if (name === 'edit') {
          return editTool
        }

        return undefined
      },
      askApproval: async (input) => {
        asked.push(input.pause)

        return 'approved'
      },
      dispatch: async (event) =>
        event === 'PostToolUse'
          ? { ...emptyOutcome(), additionalContext: ['remember this'] }
          : emptyOutcome(),
    })

    nested = createNestedCalls({
      gate,
      runSignal: signal,
      budget: { take: () => true, limit: () => 20 },
      show: (parentId, call) => shown.push({ parentId, call }),
      limiter: createLimiter(4),
    })

    await nested.call({
      parentId: 'root-part',
      parentTool: 'codemode',
      name: 'worker',
      args: { prompt: 'edit file' },
      signal,
      onApprovalWait: (waiting) => events.push(waiting),
    })

    expect(asked).toHaveLength(1)
    expect(asked[0]?.partId).toBe('root-part')
    expect(shown.every((entry) => entry.parentId === 'root-part')).toBe(true)
    expect(nested.takeHookContext('root-part')).toContain('remember this')

    // Direct approval wait callback fires true then false around askApproval
    const { gate: waitGate } = makeGate()
    await waitGate.clear(editCall, {
      signal,
      parent: { id: 'root-part', tool: 'codemode' },
      forceApproval: true,
      onApprovalWait: (waiting) => events.push(waiting),
    })
    expect(events).toEqual([true, false])
  })

  it('serializes captureBefore and execute for concurrent edits targeting the same file', async () => {
    const timeline: string[] = []
    let notifyFirstStarted = () => {}
    const firstStarted = new Promise<void>((resolve) => {
      notifyFirstStarted = resolve
    })
    let releaseFirst = () => {}
    const firstHold = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let runs = 0

    const slowEditTool = {
      name: 'edit',
      description: '',
      parameters: {},
      execute: async (id: string) => {
        timeline.push(`execute:start:${id}`)
        runs += 1

        if (runs === 1) {
          notifyFirstStarted()
          await firstHold
        }

        timeline.push(`execute:end:${id}`)

        return { content: [] }
      },
    } as unknown as AgentTool<any>

    const { gate } = makeGate({
      captureBefore: async (_tool, args) => {
        const tag = (args as { tag?: string }).tag ?? 'unknown'
        timeline.push(`capture:${tag}`)
      },
      backendOf: () => null,
    })

    const first = gate.run(
      {
        call: {
          type: 'toolCall',
          id: 'call-1',
          name: 'edit',
          arguments: { path: 'src/a.ts', tag: '1' },
        },
        tool: slowEditTool,
      },
      { signal },
    )

    const second = gate.run(
      {
        call: {
          type: 'toolCall',
          id: 'call-2',
          name: 'edit',
          arguments: { path: 'src/a.ts', tag: '2' },
        },
        tool: slowEditTool,
      },
      { signal },
    )

    await firstStarted
    await new Promise((resolve) => setImmediate(resolve))
    expect(timeline).toEqual(['capture:1', 'execute:start:call-1'])

    releaseFirst()
    await Promise.all([first, second])
    expect(timeline).toEqual([
      'capture:1',
      'execute:start:call-1',
      'execute:end:call-1',
      'capture:2',
      'execute:start:call-2',
      'execute:end:call-2',
    ])
  })

  it('fits images only for top-level tool calls and appends fit notes to output', async () => {
    const fitImages = vi.fn(async (images: readonly ChatImage[]) => ({
      images: images.map((image) => ({ ...image, data: 'fitted' })),
      notes: ['Resized from 3000x2000 to 2000x1333.'],
    }))
    const imageTool = {
      name: 'shot',
      description: '',
      parameters: {},
      execute: async () => ({
        content: [
          { type: 'text', text: 'captured' },
          { type: 'image', data: 'raw', mimeType: 'image/png' },
        ],
      }),
    } as unknown as AgentTool<any>
    const { gate } = makeGate({ fitImages })

    const topEntry: PlannedCall = {
      call: { type: 'toolCall', id: 'c1', name: 'shot', arguments: {} },
      tool: imageTool,
    }
    await gate.run(topEntry, { signal })

    expect(fitImages).toHaveBeenCalledTimes(1)
    expect(topEntry.images).toEqual([{ data: 'fitted', mimeType: 'image/png' }])
    expect(topEntry.output).toContain('captured')
    expect(topEntry.output).toContain('Resized from 3000x2000 to 2000x1333.')

    const nestedEntry: PlannedCall = {
      call: { type: 'toolCall', id: 'c2', name: 'shot', arguments: {} },
      tool: imageTool,
      parent: { id: 'root-part', tool: 'codemode' },
    }
    await gate.run(nestedEntry, { signal })

    expect(fitImages).toHaveBeenCalledTimes(1)
    expect(nestedEntry.images).toEqual([{ data: 'raw', mimeType: 'image/png' }])
  })

  it('records valid nested tool subject and drops oversized or throwing subjects', async () => {
    const shown: { parentId: string; call: ChatNestedCall }[] = []
    const toolWithSubject = Object.assign(
      {
        name: 'write',
        description: '',
        parameters: {},
        execute: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      },
      { subject: (args: { path?: string }) => ({ path: args.path }) },
    ) as unknown as AgentTool<any>
    const oversizedTool = Object.assign(
      {
        name: 'huge',
        description: '',
        parameters: {},
        execute: async () => ({ content: [] }),
      },
      { subject: () => ({ blob: 'x'.repeat(2000) }) },
    ) as unknown as AgentTool<any>
    const throwingTool = Object.assign(
      {
        name: 'boom',
        description: '',
        parameters: {},
        execute: async () => ({ content: [] }),
      },
      {
        subject: () => {
          throw new Error('subject failed')
        },
      },
    ) as unknown as AgentTool<any>

    const { gate } = makeGate({
      lookup: (name) => {
        if (name === 'write') {
          return toolWithSubject
        }

        if (name === 'huge') {
          return oversizedTool
        }

        if (name === 'boom') {
          return throwingTool
        }

        return undefined
      },
    })
    const nested = createNestedCalls({
      gate,
      runSignal: signal,
      budget: { take: () => true, limit: () => 20 },
      show: (parentId, call) => shown.push({ parentId, call }),
      limiter: createLimiter(4),
    })

    await nested.call({
      parentId: 'root',
      parentTool: 'codemode',
      name: 'write',
      args: { content: 'a'.repeat(500), path: 'src/target.ts' },
      signal,
    })
    await nested.call({
      parentId: 'root',
      parentTool: 'codemode',
      name: 'huge',
      args: {},
      signal,
    })
    await nested.call({
      parentId: 'root',
      parentTool: 'codemode',
      name: 'boom',
      args: {},
      signal,
    })

    const settled = shown.filter((entry) => entry.call.status === 'ok')
    expect(settled[0]?.call.subject).toEqual({ path: 'src/target.ts' })
    expect(settled[1]?.call.subject).toBeUndefined()
    expect(settled[2]?.call.subject).toBeUndefined()
  })

  it('enforces tool callers boundaries and propagates control.terminate only on success', async () => {
    const scriptOnlyTool = {
      name: 'script_only',
      description: '',
      parameters: {},
      callers: ['tools'],
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    } as unknown as AgentTool<any>
    const modelOnlyTool = {
      name: 'model_only',
      description: '',
      parameters: {},
      callers: ['model'],
      execute: async () => ({
        content: [{ type: 'text', text: 'ok' }],
        control: { terminate: true },
      }),
    } as unknown as AgentTool<any>
    const failingTerminateTool = {
      name: 'fail_term',
      description: '',
      parameters: {},
      execute: async () => ({
        content: [{ type: 'text', text: 'nope' }],
        isError: true,
        control: { terminate: true },
      }),
    } as unknown as AgentTool<any>
    const tools = new Map([
      ['script_only', scriptOnlyTool],
      ['model_only', modelOnlyTool],
      ['fail_term', failingTerminateTool],
    ])
    const { gate } = makeGate({ lookup: (name) => tools.get(name) })

    const directScriptOnly = await gate.clear(
      { type: 'toolCall', id: 'c1', name: 'script_only', arguments: {} },
      { signal },
    )
    expect(directScriptOnly.refused).toBe(true)

    const nestedModelOnly = await gate.clear(
      { type: 'toolCall', id: 'c2', name: 'model_only', arguments: {} },
      { signal, parent: { id: 'p', tool: 'codemode' } },
    )
    expect(nestedModelOnly.refused).toBe(true)

    const okEntry = await gate.clear(
      { type: 'toolCall', id: 'c3', name: 'model_only', arguments: {} },
      { signal },
    )
    await gate.run(okEntry, { signal })
    expect(okEntry.terminate).toBe(true)

    const errEntry = await gate.clear(
      { type: 'toolCall', id: 'c4', name: 'fail_term', arguments: {} },
      { signal },
    )
    await gate.run(errEntry, { signal })
    expect(errEntry.terminate).toBeUndefined()
  })
})
