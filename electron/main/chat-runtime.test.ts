import type { ModelRound } from './chat-stream.js'
import { describe, expect, it } from 'vite-plus/test'
import {
  abortRun,
  bumpRevision,
  claimCompaction,
  claimRun,
  dropRuntime,
  findRuntime,
  hasBusySessions,
  isBusy,
  onBusyStateChange,
  releaseCompaction,
  releaseRun,
  revisionOf,
  runOf,
  runtimeOf,
  setRunRetry,
} from './chat-runtime.js'

describe('chat runtime', () => {
  it('holds one claim per conversation', () => {
    const run = claimRun('s-one')

    expect(isBusy('s-one')).toBe(true)
    expect(runOf('s-one')).toBe(run)
    expect(() => claimRun('s-one')).toThrow()
    expect(() => claimCompaction('s-one')).toThrow()

    releaseRun('s-one', run)
    expect(isBusy('s-one')).toBe(false)
  })

  it('lets a holder that lost the slot release nothing', () => {
    const run = claimRun('s-stale')

    releaseRun('s-stale', run)
    const next = claimRun('s-stale')

    releaseRun('s-stale', run)
    expect(runOf('s-stale')).toBe(next)

    releaseRun('s-stale', next)
    expect(isBusy('s-stale')).toBe(false)
  })

  it('waits for an open thought before aborting, otherwise stops at once', () => {
    const run = claimRun('s-abort')

    run.round = { deferStop: () => true } as ModelRound
    expect(abortRun('s-abort', 'afterThinking')).toBe(true)
    expect(run.controller.signal.aborted).toBe(false)

    run.round = { deferStop: () => false } as ModelRound
    expect(abortRun('s-abort', 'afterThinking')).toBe(true)
    expect(run.controller.signal.aborted).toBe(true)

    const now = claimRun('s-abort-now')

    now.round = { deferStop: () => true } as ModelRound
    expect(abortRun('s-abort-now')).toBe(true)
    expect(now.controller.signal.aborted).toBe(true)

    releaseRun('s-abort', run)
    releaseRun('s-abort-now', now)
  })

  it('aborts a manual compaction and reports idle on an unclaimed conversation', () => {
    expect(abortRun('s-idle')).toBe(false)

    const controller = claimCompaction('s-compact')

    expect(runOf('s-compact')).toBeUndefined()
    expect(runtimeOf('s-compact').claim?.kind).toBe('compaction')
    expect(abortRun('s-compact')).toBe(true)
    expect(controller.signal.aborted).toBe(true)

    releaseCompaction('s-compact', controller)
    expect(isBusy('s-compact')).toBe(false)
  })

  it('keeps the latest compaction when a replaced one releases', () => {
    const first = claimCompaction('s-replace')

    releaseCompaction('s-replace', first)
    const second = claimCompaction('s-replace')

    releaseCompaction('s-replace', first)
    expect(runtimeOf('s-replace').claim?.kind).toBe('compaction')

    releaseCompaction('s-replace', second)
    expect(isBusy('s-replace')).toBe(false)
  })

  it('counts revisions and notices per conversation without creating state on reads', () => {
    expect(revisionOf('s-rev')).toBe(0)
    expect(findRuntime('s-rev')).toBeUndefined()

    expect(bumpRevision('s-rev')).toBe(1)
    expect(bumpRevision('s-rev')).toBe(2)
    expect(revisionOf('s-rev')).toBe(2)

    runtimeOf('s-rev').error = 'failed'
    setRunRetry('s-rev', { attempt: 1, attempts: 3 })
    expect(findRuntime('s-rev')?.retry).toEqual({ attempt: 1, attempts: 3 })

    setRunRetry('s-rev', undefined)
    expect(findRuntime('s-rev')?.retry).toBeUndefined()
    expect(findRuntime('s-rev')?.error).toBe('failed')
  })

  it('drops every trace and aborts whatever was still in flight', () => {
    const run = claimRun('s-drop')
    const runtime = runtimeOf('s-drop')

    runtime.error = 'boom'
    runtime.suggestion = new AbortController()
    runtime.title = new AbortController()

    dropRuntime('s-drop')

    expect(run.controller.signal.aborted).toBe(true)
    expect(runtime.suggestion.signal.aborted).toBe(true)
    expect(runtime.title.signal.aborted).toBe(true)
    expect(isBusy('s-drop')).toBe(false)
    expect(findRuntime('s-drop')).toBeUndefined()
    // Nothing from the dropped conversation leaks into the next one that reuses the id
    expect(bumpRevision('s-drop')).toBe(1)
  })

  it('emits busy-state transitions only when overall activity flips between idle and busy', () => {
    const events: boolean[] = []
    const stop = onBusyStateChange((busy) => events.push(busy))

    try {
      expect(hasBusySessions()).toBe(false)

      const first = claimRun('s-busy-1')
      const second = claimCompaction('s-busy-2')

      expect(hasBusySessions()).toBe(true)
      expect(events).toEqual([true])

      releaseRun('s-busy-1', first)
      expect(hasBusySessions()).toBe(true)
      expect(events).toEqual([true])

      dropRuntime('s-busy-2')
      expect(hasBusySessions()).toBe(false)
      expect(events).toEqual([true, false])
      expect(second.signal.aborted).toBe(true)
    } finally {
      stop()
    }
  })
})
