import type { ChatAbortMode, ChatPart, ChatRetryNotice, ChatUsage } from '../../shared/chat/chat.js'
import type { ModelRound } from './chat-stream.js'
import { AppError } from '../../shared/core/app-error.js'

/**
 * The in-memory state of one conversation: the slot it holds, what the window reads besides its
 * transcript, and the side jobs it still has in flight. The durable half lives in chat-store.
 */

export type ChatRun = {
  controller: AbortController
  parts: ChatPart[]
  /** The reply row a reloading window reads pictures from. */
  replyId?: string
  flushDeltas?: () => void
  /** A summary paid by this run; the claim is still the run's. */
  compacting?: boolean
  continuing?: boolean
  /** What the reply cost before this run appended to it, so its totals stay the reply's own. */
  resumeUsage?: ChatUsage
  /** The endpoint's time for that earlier half, so the reply's rate keeps one denominator. */
  resumeResponseMs?: number
  /** The reply's duration before this run appended to it, so the total keeps growing. */
  resumeDurationMs?: number
  /** Epoch ms the turn began; the renderer's live clock counts from it. */
  startedAt?: number
  /** Monotonic start taken with `startedAt`, so both clocks describe one instant. */
  startedPerf?: number
  /** Set when the last request ended, before the checkpoint has finished writing. */
  durationMs?: number
  /** Context contributed by hooks; appended to the per-turn message, never to the cached prompt. */
  hookContext: string[]
  /** The model request in flight; its round owns the open thought and a deferred stop. */
  round?: ModelRound
}

/** One slot per conversation: a run and a compaction cannot overlap. */
export type Claim =
  | { kind: 'run'; run: ChatRun }
  | { kind: 'compaction'; controller: AbortController }

type SessionRuntime = {
  claim?: Claim
  /** The last failure the user should see; the next turn clears it. */
  error?: string
  /** How far a failed request got through its retries, while it is being retried. */
  retry?: ChatRetryNotice
  /** Monotonic; orders a snapshot against the events sent while it was read. */
  revision: number
  /** Forces this reply's parts to disk on quit, so a lost window does not lose the text. */
  flusher?: () => void
  /** The follow-up suggestion job of the last finished reply. */
  suggestion?: AbortController
  /** The automatic title request in flight. */
  title?: AbortController
  /** Background pre-compaction job running independently of blocking UI state. */
  backgroundCompaction?: AbortController
  /** Set once the automatic title ran, or a rename took the title over. */
  titleTried: boolean
  /** The cwd the session hooks last saw, so a move emits `CwdChanged` once. */
  hookCwd?: string
}

const runtimes = new Map<string, SessionRuntime>()

/** Read-only lookup: a conversation with no runtime state is idle and holds nothing. */
export const findRuntime = (id: string): SessionRuntime | undefined => runtimes.get(id)

export const runtimeOf = (id: string): SessionRuntime => {
  let runtime = runtimes.get(id)

  if (!runtime) {
    runtime = { revision: 0, titleTried: false }
    runtimes.set(id, runtime)
  }

  return runtime
}

export const allRuntimes = () => runtimes.values()

export const runOf = (id: string): ChatRun | undefined => {
  const claim = runtimes.get(id)?.claim

  return claim?.kind === 'run' ? claim.run : undefined
}

export const isBusy = (id: string) => runtimes.get(id)?.claim !== undefined

export const busySessionIds = (): string[] =>
  [...runtimes.entries()].filter(([, runtime]) => runtime.claim !== undefined).map(([id]) => id)

/** Whether a live run holds the slot and can absorb a steered prompt at its next boundary. */
export const runInFlight = (id: string) => runOf(id) !== undefined

export const setBackgroundCompaction = (id: string, controller: AbortController) => {
  runtimeOf(id).backgroundCompaction = controller
}

export const clearBackgroundCompaction = (id: string, controller: AbortController) => {
  const runtime = runtimes.get(id)

  if (runtime?.backgroundCompaction === controller) {
    runtime.backgroundCompaction = undefined
  }
}

export const abortBackgroundCompaction = (id: string) => {
  const runtime = runtimes.get(id)

  if (!runtime?.backgroundCompaction) {
    return
  }

  runtime.backgroundCompaction.abort()
  runtime.backgroundCompaction = undefined
}

let cascadeAbort: ((id: string) => void) | undefined

export const setCascadeAbort = (fn: (id: string) => void) => {
  cascadeAbort = fn
}

const busyListeners = new Set<(busy: boolean) => void>()

export const hasBusySessions = () => {
  for (const runtime of runtimes.values()) {
    if (runtime.claim !== undefined) {
      return true
    }
  }

  return false
}

export const onBusyStateChange = (listener: (busy: boolean) => void): (() => void) => {
  busyListeners.add(listener)

  return () => {
    busyListeners.delete(listener)
  }
}

const notifyBusyChange = (wasBusy: boolean) => {
  const nowBusy = hasBusySessions()

  if (nowBusy === wasBusy) {
    return
  }

  for (const listener of busyListeners) {
    listener(nowBusy)
  }
}

/**
 * Aborts the run or the manual compaction in flight; `false` means the conversation is idle.
 * Direct child subagents are aborted alongside their parent.
 */
export const abortRun = (id: string, mode: ChatAbortMode = 'now') => {
  const claim = runtimes.get(id)?.claim
  let aborted = false

  if (claim) {
    if (claim.kind === 'run') {
      if (mode === 'afterThinking' && claim.run.round?.deferStop()) {
        return true
      }

      abortBackgroundCompaction(id)
      // An automatic compaction runs under the run's controller, so this aborts it too
      claim.run.controller.abort()
    } else {
      abortBackgroundCompaction(id)
      claim.controller.abort()
    }

    aborted = true
  }

  cascadeAbort?.(id)

  return aborted
}

/** Claims the slot before any await, so a stop clicked while the model resolves has a run to abort. */
export const claimRun = (id: string): ChatRun => {
  const runtime = runtimeOf(id)

  if (runtime.claim) {
    throw new AppError('chat.busy')
  }

  const wasBusy = hasBusySessions()
  const run: ChatRun = { controller: new AbortController(), parts: [], hookContext: [] }

  runtime.claim = { kind: 'run', run }
  notifyBusyChange(wasBusy)

  return run
}

export const claimCompaction = (id: string): AbortController => {
  const runtime = runtimeOf(id)

  if (runtime.claim) {
    throw new AppError('chat.busy')
  }

  const wasBusy = hasBusySessions()

  abortBackgroundCompaction(id)

  const controller = new AbortController()

  runtime.claim = { kind: 'compaction', controller }
  notifyBusyChange(wasBusy)

  return controller
}

/** `run` makes a holder that already lost the slot unable to release the one that replaced it. */
export const releaseRun = (id: string, run: ChatRun) => {
  const runtime = runtimes.get(id)

  if (runtime?.claim?.kind === 'run' && runtime.claim.run === run) {
    const wasBusy = hasBusySessions()

    runtime.claim = undefined
    notifyBusyChange(wasBusy)
  }
}

export const releaseCompaction = (id: string, controller: AbortController) => {
  const runtime = runtimes.get(id)

  if (runtime?.claim?.kind === 'compaction' && runtime.claim.controller === controller) {
    const wasBusy = hasBusySessions()

    runtime.claim = undefined
    notifyBusyChange(wasBusy)
  }
}

export const isClaimedBy = (id: string, run: ChatRun) => runOf(id) === run

/** Forgets everything about a conversation and aborts whatever it still had in flight. */
export const dropRuntime = (id: string) => {
  const runtime = runtimes.get(id)

  if (!runtime) {
    return
  }

  const wasBusy = hasBusySessions()

  if (runtime.claim?.kind === 'run') {
    runtime.claim.run.controller.abort()
  } else {
    runtime.claim?.controller.abort()
  }

  runtime.suggestion?.abort()
  runtime.title?.abort()
  runtime.backgroundCompaction?.abort()
  runtimes.delete(id)
  notifyBusyChange(wasBusy)
}

export const revisionOf = (id: string) => runtimes.get(id)?.revision ?? 0

export const bumpRevision = (id: string) => {
  const runtime = runtimeOf(id)

  runtime.revision += 1

  return runtime.revision
}

export const setRunRetry = (id: string, retry: ChatRetryNotice | undefined) => {
  if (retry) {
    runtimeOf(id).retry = retry

    return
  }

  const runtime = runtimes.get(id)

  if (runtime) {
    runtime.retry = undefined
  }
}
