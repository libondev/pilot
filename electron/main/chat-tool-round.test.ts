import type { ChatPart } from '../../shared/chat/chat.js'
import type { Folded } from './chat-parts.js'
import type { ToolRoundDeps } from './chat-tool-round.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { Message, ToolCall } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vite-plus/test'
import { withToolCall } from './chat-parts.js'
import { createToolRound } from './chat-tool-round.js'

const toolCall = (id: string, name = 'read'): ToolCall =>
  ({ type: 'toolCall', id, name, arguments: {} }) as ToolCall

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

const makeHarness = (
  calls: ToolCall[],
  overrides: {
    gateRun?: (entry: {
      call: ToolCall
      output?: string
      isError?: boolean
      terminate?: boolean
    }) => Promise<void>
    dispatch?: (
      event: string,
      payload: Record<string, unknown>,
      ctx: unknown,
    ) => Promise<Record<string, unknown>>
    takeDeferredStop?: () => string | undefined
    takeDeclarations?: () => AgentTool<any>[]
    concurrency?: number
  } = {},
) => {
  let parts: ChatPart[] = calls.reduce<ChatPart[]>(
    (list, call) => withToolCall(list, call).parts,
    [],
  )
  const commits: Folded[] = []
  const records: { message: Message; images?: readonly string[] }[] = []
  const hookContexts: string[] = []
  const stopped: string[] = []
  const events: string[] = []
  const batches: Record<string, unknown>[] = []
  const started: string[] = []
  const intents: { callId: string; toolName: string }[] = []

  const deps: ToolRoundDeps = {
    signal: new AbortController().signal,
    gate: {
      clear: async (call) => ({
        call,
        tool: {
          name: call.name,
          ...(call.name === 'read' ? { concurrencySafe: true } : {}),
        } as unknown as AgentTool<any>,
      }),
      run: async (entry) => {
        started.push(entry.call.id)

        if (overrides.gateRun) {
          await overrides.gateRun(
            entry as {
              call: ToolCall
              output?: string
              isError?: boolean
              terminate?: boolean
            },
          )

          return
        }

        entry.output = `${entry.call.name} done`
      },
    },
    nested: { takeHookContext: () => undefined },
    reply: {
      parts: () => parts,
      setParts: (next) => {
        parts = next
      },
      commit: (folded) => {
        commits.push(folded)
        parts = folded.parts

        return folded
      },
      flushNestedShows: () => events.push('flushNestedShows'),
    },
    record: (message, images) => {
      records.push(images ? { message, images } : { message })
    },
    recordIntents: (entries) => {
      for (const entry of entries) {
        intents.push({ callId: entry.call.id, toolName: entry.call.name })
      }
    },
    hookCtx: () => ({}) as ReturnType<ToolRoundDeps['hookCtx']>,
    dispatch: (async (event: string, payload: Record<string, unknown>) => {
      events.push(event)
      batches.push(payload)

      if (overrides.dispatch) {
        return {
          results: [],
          additionalContext: [],
          notices: [],
          ...(await overrides.dispatch(event, payload, {})),
        }
      }

      return { results: [], additionalContext: [], notices: [] }
    }) as unknown as ToolRoundDeps['dispatch'],
    takeDeferredStop: overrides.takeDeferredStop ?? (() => undefined),
    stopFromHook: (reason, event) => stopped.push(`${reason}:${event}`),
    pushHookContext: (text) => hookContexts.push(text),
    takeDeclarations: overrides.takeDeclarations ?? (() => []),
    concurrency: overrides.concurrency ?? 4,
  }

  return {
    round: createToolRound(deps),
    parts: () => parts,
    commits,
    records,
    hookContexts,
    stopped,
    events,
    batches,
    started,
  }
}

describe('tool round', () => {
  it('runs consecutive read-only calls together, keeps a barrier for other calls, and records in call order', async () => {
    const calls = [toolCall('c1'), toolCall('c2'), toolCall('c3', 'edit'), toolCall('c4')]
    const first = deferred()
    const second = deferred()
    const harness = makeHarness(calls, {
      gateRun: async (entry) => {
        if (entry.call.id === 'c1') {
          await first.promise
          entry.output = 'first done'
        } else if (entry.call.id === 'c2') {
          await second.promise
          entry.output = 'second failed'
          entry.isError = true
        } else if (entry.call.id === 'c3') {
          entry.output = 'edited'
        } else {
          entry.output = 'fourth done'
        }
      },
    })

    const running = harness.round.run(calls)

    // Both read-only calls start before either finishes; the write waits for them and runs alone
    while (harness.started.length < 2) {
      await new Promise((resolve) => setTimeout(resolve, 1))
    }

    expect(harness.started).toEqual(['c1', 'c2'])

    first.resolve()
    second.resolve()
    await running

    expect(harness.started).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(harness.records.map((entry) => entry.message)).toMatchObject([
      { role: 'toolResult', toolCallId: 'c1', isError: false },
      { role: 'toolResult', toolCallId: 'c2', isError: true },
      { role: 'toolResult', toolCallId: 'c3', isError: false },
      { role: 'toolResult', toolCallId: 'c4', isError: false },
    ])
    expect(harness.events).toContain('flushNestedShows')
    expect(harness.batches[0]).toMatchObject({
      tool_name: 'read',
      tool_results: [
        { tool_use_id: 'c1', output: 'first done', isError: false },
        { tool_use_id: 'c2', output: 'second failed', isError: true },
        { tool_use_id: 'c3', output: 'edited', isError: false },
        { tool_use_id: 'c4', output: 'fourth done', isError: false },
      ],
    })
  })

  it('keeps a question as its own serial barrier in model order', async () => {
    const calls = [toolCall('c1'), toolCall('c2', 'ask_user'), toolCall('c3')]
    const harness = makeHarness(calls, {
      gateRun: async (entry) => {
        entry.output = `${entry.call.name} done`
      },
    })

    await harness.round.run(calls)

    expect(harness.started).toEqual(['c1', 'c2', 'c3'])
    expect(harness.records.map((entry) => entry.message)).toMatchObject([
      { role: 'toolResult', toolCallId: 'c1' },
      { role: 'toolResult', toolCallId: 'c2' },
      { role: 'toolResult', toolCallId: 'c3' },
    ])
  })

  it('caps a read-only batch at the configured concurrency', async () => {
    const calls = [toolCall('c1'), toolCall('c2'), toolCall('c3')]
    let active = 0
    let peak = 0
    const harness = makeHarness(calls, {
      concurrency: 2,
      gateRun: async (entry) => {
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active -= 1
        entry.output = 'done'
      },
    })

    await harness.round.run(calls)

    expect(peak).toBeLessThanOrEqual(2)
    expect(harness.started).toEqual(['c1', 'c2', 'c3'])
  })

  it('replays declarations loaded during the batch after its results', async () => {
    const call = toolCall('c1')
    const loaded = { name: 'tool_x', description: 'X', parameters: {} }
    const harness = makeHarness([call], {
      takeDeclarations: () => [loaded as unknown as AgentTool<any>],
    })

    await harness.round.run([call])

    const record = harness.records.at(-1)?.message as Message & { toolsAdded?: unknown[] }

    expect(record.role).toBe('system')
    expect(record.toolsAdded).toHaveLength(1)
    expect(record.toolsAdded?.[0]).toMatchObject({ name: 'tool_x' })
    expect(harness.parts().some((part) => part.type === 'tools')).toBe(true)
  })

  it('reports a deferred stop and a PostToolBatch block, and appends its context', async () => {
    const call = toolCall('c1')
    const harness = makeHarness([call], {
      dispatch: async () => ({ additionalContext: ['batch note'], blockReason: 'blocked' }),
      takeDeferredStop: () => 'pre-tool stop',
    })

    await harness.round.run([call])

    expect(harness.hookContexts).toEqual(['batch note'])
    expect(harness.stopped).toEqual(['pre-tool stop:PostToolBatch', 'blocked:PostToolBatch'])
  })

  it('returns terminate true only when every call in the round succeeded with terminate', async () => {
    const c1 = toolCall('c1')
    const c2 = toolCall('c2')
    const allTerminate = makeHarness([c1, c2], {
      gateRun: async (entry) => {
        entry.output = 'done'
        entry.terminate = true
      },
    })
    expect(await allTerminate.round.run([c1, c2])).toEqual({ terminate: true })

    const mixed = makeHarness([c1, c2], {
      gateRun: async (entry) => {
        entry.output = 'done'
        entry.terminate = entry.call.id === 'c1'
      },
    })
    expect(await mixed.round.run([c1, c2])).toEqual({ terminate: false })

    const errored = makeHarness([c1], {
      gateRun: async (entry) => {
        entry.output = 'boom'
        entry.isError = true
        entry.terminate = true
      },
    })
    expect(await errored.round.run([c1])).toEqual({ terminate: false })
  })
})
