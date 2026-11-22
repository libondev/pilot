import type { ChatApprovalPause } from '../../shared/chat/chat.js'
import type { CallGateDeps } from './chat-gate.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { ToolCall } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vite-plus/test'
import { emptyOutcome } from '../../shared/hooks/types.js'
import { createCallGate } from './chat-gate.js'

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
    resolvePath: (path) => ({ path, note: null }),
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
    ensureGitBaseline: async () => {},
    captureBefore: () => {},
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
})
