import type { SubagentHost, SubagentSpawnResult, ToolHost } from './types.js'
import { describe, expect, it, vi } from 'vite-plus/test'
import { delegateModule } from './delegate.js'

const makeResult = (overrides: Partial<SubagentSpawnResult> = {}): SubagentSpawnResult => ({
  id: 'sub-1',
  agentId: 'worker',
  agentName: 'Worker',
  status: 'done',
  text: 'All done.',
  steps: 2,
  files: ['src/app.ts'],
  ...overrides,
})

const makeHost = (subagents?: Partial<SubagentHost>): ToolHost =>
  ({
    cwd: '/repo',
    resolvePath: (path: string) => ({ path, location: { connectionId: 'local', path } }),
    roots: [{ label: 'repo', path: '/repo', connectionId: 'local' }],
    notify: () => undefined,
    ask: async () => ({}),
    setTodos: () => undefined,
    ...(subagents
      ? {
          subagents: {
            spawn: vi.fn(async () => makeResult()),
            resume: vi.fn(async () => makeResult({ text: 'Continued.' })),
            list: () => [],
            read: () => ({
              id: 'sub-1',
              title: 'Task',
              agentId: 'worker',
              agentName: 'Worker',
              status: 'done' as const,
              messages: [],
            }),
            wait: async () => makeResult(),
            steer: async () => false,
            followUp: async () => undefined,
            stop: () => false,
            ...subagents,
          },
        }
      : {}),
  }) as unknown as ToolHost

describe('delegateModule', () => {
  it('returns an error when delegation is unavailable', async () => {
    const tool = delegateModule.create(makeHost())
    const result = await tool.execute('call-0', { agent: 'worker', prompt: 'do work' })

    expect(result.isError).toBe(true)
    expect(result.content[0]).toEqual({
      type: 'text',
      text: 'Delegation is not available in this conversation.',
    })
  })

  it('calls spawn when subagent_id is omitted or blank', async () => {
    const spawn = vi.fn(async () => makeResult())
    const resume = vi.fn(async () => makeResult())
    const tool = delegateModule.create(makeHost({ spawn, resume }))
    const signal = new AbortController().signal

    const first = await tool.execute(
      'call-1',
      { agent: ' worker ', prompt: 'new task', title: 'New task' },
      signal,
    )
    await tool.execute('call-2', { agent: 'worker', prompt: 'another', subagent_id: '   ' }, signal)

    expect(spawn).toHaveBeenCalledTimes(2)
    expect(spawn).toHaveBeenNthCalledWith(1, {
      agentId: 'worker',
      prompt: 'new task',
      title: 'New task',
      background: undefined,
      parentToolCallId: 'call-1',
      signal,
    })
    expect(resume).not.toHaveBeenCalled()
    expect(first.content[0]).toEqual({
      type: 'text',
      text: 'Subagent ID: sub-1 (Worker)\n\nAll done.',
    })
    expect(first.details).toEqual({
      subagentId: 'sub-1',
      agentId: 'worker',
      agentName: 'Worker',
      status: 'done',
      steps: 2,
      files: ['src/app.ts'],
    })
  })

  it('calls resume when subagent_id is provided and formats background and error results', async () => {
    const spawn = vi.fn(async () => makeResult())
    const resume = vi
      .fn<SubagentHost['resume']>()
      .mockResolvedValueOnce(
        makeResult({ id: 'sub-9', status: 'running', text: 'Continued in background.' }),
      )
      .mockResolvedValueOnce(makeResult({ id: 'sub-9', status: 'error', text: 'Build failed.' }))
    const tool = delegateModule.create(makeHost({ spawn, resume }))
    const signal = new AbortController().signal

    const bg = await tool.execute(
      'call-3',
      {
        agent: ' worker ',
        subagent_id: ' sub-9 ',
        prompt: 'fix lint',
        background: true,
      },
      signal,
    )
    const err = await tool.execute(
      'call-4',
      {
        agent: 'worker',
        subagent_id: 'sub-9',
        prompt: 'try again',
      },
      signal,
    )

    expect(spawn).not.toHaveBeenCalled()
    expect(resume).toHaveBeenCalledTimes(2)
    expect(resume).toHaveBeenNthCalledWith(1, {
      subagentId: 'sub-9',
      agentId: 'worker',
      prompt: 'fix lint',
      background: true,
      parentToolCallId: 'call-3',
      signal,
    })
    expect(bg.content[0]).toEqual({ type: 'text', text: 'Continued in background.' })
    expect(bg.isError).toBeUndefined()
    expect(err.content[0]).toEqual({
      type: 'text',
      text: 'Subagent ID: sub-9 (Worker)\n\nBuild failed.',
    })
    expect(err.isError).toBe(true)
  })
})
