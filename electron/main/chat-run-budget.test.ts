import type { ChatLimitDecision } from '../../shared/chat/chat.js'
import type { ToolLimits } from '../../shared/tools/tool-limits.js'
import type { RunBudgetDeps } from './chat-run-budget.js'
import { describe, expect, it, vi } from 'vite-plus/test'
import { AppError } from '../../shared/core/app-error.js'
import { createRunBudget } from './chat-run-budget.js'

const limitsOf = (overrides: Partial<ToolLimits> = {}): ToolLimits => ({
  limitsEnabled: true,
  maxRounds: 1,
  maxCalls: 2,
  maxExtensions: 1,
  ...overrides,
})

const makeBudget = (
  options: {
    toolLimits?: Partial<ToolLimits>
    askLimit?: RunBudgetDeps['askLimit']
  } = {},
) => {
  const abort = vi.fn()
  const notify = vi.fn()
  const askLimit =
    options.askLimit ?? (vi.fn(async () => 'continue' as const) as RunBudgetDeps['askLimit'])
  const budget = createRunBudget({
    sessionId: 's1',
    signal: new AbortController().signal,
    limits: limitsOf(options.toolLimits),
    abort,
    notify,
    askLimit,
  })

  return { budget, abort, notify, askLimit }
}

describe('run budget', () => {
  it('does not ask before the first round and extends once the user continues', async () => {
    const { budget, askLimit, notify } = makeBudget()

    expect(await budget.checkRound()).toBe(true)
    expect(askLimit).not.toHaveBeenCalled()

    budget.doneRound()
    expect(await budget.checkRound()).toBe(true)
    expect(askLimit).toHaveBeenCalledTimes(1)
    expect(askLimit).toHaveBeenCalledWith({
      sessionId: 's1',
      reason: 'rounds',
      used: 1,
      limit: 1,
      extensionsLeft: 1,
      signal: expect.any(AbortSignal),
      notify,
    })
    expect(budget.rounds()).toBe(1)

    // The extension raised the round cap by one; the next spend has no extensions left to ask for
    budget.doneRound()
    expect(await budget.checkRound()).toBe(false)
    expect(askLimit).toHaveBeenCalledTimes(1)
    expect(budget.stopReason()).toBe(new AppError('chat.toolLimit').message)
  })

  it('charges nested calls against the call limit without pausing the run', () => {
    const { budget, askLimit, abort } = makeBudget({ toolLimits: { maxCalls: 2 } })

    expect(budget.nestedTake()).toBe(true)
    expect(budget.nestedTake()).toBe(true)
    expect(budget.nestedTake()).toBe(false)
    expect(budget.nestedLimit()).toBe(2)
    expect(askLimit).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()
  })

  it('asks before a batch over the call budget and only charges it once admitted', async () => {
    const decisions: ChatLimitDecision[] = ['continue', 'stop']
    const askLimit = vi.fn(async () => decisions.shift() as ChatLimitDecision)
    const { budget, abort } = makeBudget({
      askLimit,
      toolLimits: { maxCalls: 2, maxExtensions: 2 },
    })

    expect(await budget.admitCalls(3)).toBe(true)
    // continue adds maxCalls again, so 3 calls fit in the widened budget
    expect(askLimit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ reason: 'calls', used: 0, limit: 2 }),
    )

    expect(await budget.admitCalls(2)).toBe(false)
    expect(askLimit).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ reason: 'calls', used: 3, limit: 4 }),
    )
    expect(abort).toHaveBeenCalledTimes(1)
    expect(budget.stopReason()).toBeUndefined()
  })

  it('turns limits off for the rest of the run when the user answers unlimited', async () => {
    const askLimit = vi.fn(async () => 'unlimited' as const)
    const { budget, abort } = makeBudget({
      askLimit,
      toolLimits: { maxCalls: 1, maxExtensions: 1 },
    })

    expect(await budget.admitCalls(2)).toBe(true)
    expect(askLimit).toHaveBeenCalledTimes(1)

    budget.doneRound()
    expect(await budget.checkRound()).toBe(true)
    expect(budget.nestedTake()).toBe(true)
    expect(askLimit).toHaveBeenCalledTimes(1)
    expect(abort).not.toHaveBeenCalled()
  })
})
