import type { ChatLimitDecision } from '../../shared/chat/chat.js'
import type { ToolLimits } from '../../shared/tools/tool-limits.js'
import { AppError } from '../../shared/core/app-error.js'

export type RunBudgetDeps = {
  sessionId: string
  signal: AbortSignal
  limits: ToolLimits
  abort: () => void
  notify: () => void
  askLimit: (input: {
    sessionId: string
    reason: 'rounds' | 'calls'
    used: number
    limit: number
    extensionsLeft: number
    signal: AbortSignal | undefined
    notify: () => void
  }) => Promise<ChatLimitDecision>
}

export type RunBudget = {
  /** Before a round asks the model: true lets it through, false ends the turn. */
  checkRound: () => Promise<boolean>
  /** One round was answered by the model, whatever it carried. */
  doneRound: () => void
  /** Rounds answered so far; the first request needs no re-measure. */
  rounds: () => number
  /** Before a tool batch runs: false ends the turn; true charges its calls to the budget. */
  admitCalls: (count: number) => Promise<boolean>
  /** A script's calls draw on the same budget; over the limit fails the call without pausing. */
  nestedTake: () => boolean
  nestedLimit: () => number
  /** The message shown when every extension was spent on the budget pause. */
  stopReason: () => string | undefined
}

export const createRunBudget = (deps: RunBudgetDeps): RunBudget => {
  const { limits, signal } = deps
  let limited = limits.limitsEnabled
  let maxRounds = limits.maxRounds
  let maxCalls = limits.maxCalls
  let callsUsed = 0
  let rounds = 0
  let extensions = 0
  let limitStop: string | undefined

  /**
   * Pauses the run on a spent budget. False means the run ends: the user stopped it, or every
   * extension is gone. Only the user can tell a long task from a loop, so both limits ask.
   */
  const askBudget = async (reason: 'rounds' | 'calls', used: number, limit: number) => {
    if (extensions >= limits.maxExtensions) {
      limitStop = new AppError('chat.toolLimit').message

      return false
    }

    const decision = await deps.askLimit({
      sessionId: deps.sessionId,
      reason,
      used,
      limit,
      extensionsLeft: limits.maxExtensions - extensions,
      signal,
      notify: deps.notify,
    })

    if (decision === 'unlimited') {
      limited = false

      return true
    }

    if (decision === 'stop') {
      deps.abort()

      return false
    }

    extensions += 1
    maxRounds += limits.maxRounds
    maxCalls += limits.maxCalls

    return true
  }

  const checkRound = async () => {
    if (!limited || rounds <= 0 || (rounds < maxRounds && callsUsed < maxCalls)) {
      return true
    }

    const overCalls = callsUsed >= maxCalls

    return askBudget(
      overCalls ? 'calls' : 'rounds',
      overCalls ? callsUsed : rounds,
      overCalls ? maxCalls : maxRounds,
    )
  }

  const admitCalls = async (count: number) => {
    if (limited && callsUsed + count > maxCalls) {
      const canGo = await askBudget('calls', callsUsed, maxCalls)

      if (!canGo) {
        return false
      }
    }

    callsUsed += count

    return true
  }

  return {
    checkRound,
    doneRound: () => {
      rounds += 1
    },
    rounds: () => rounds,
    admitCalls,
    nestedTake: () => {
      if (limited && callsUsed >= maxCalls) {
        return false
      }

      callsUsed += 1

      return true
    },
    nestedLimit: () => maxCalls,
    stopReason: () => limitStop,
  }
}
