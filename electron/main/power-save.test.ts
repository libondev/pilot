import { describe, expect, it, vi } from 'vite-plus/test'
import { createSleepBlocker } from './power-save.js'

const makeBackend = () => {
  let nextId = 1
  const active = new Set<number>()

  return {
    active,
    start: vi.fn(() => {
      const id = nextId++

      active.add(id)

      return id
    }),
    stop: vi.fn((id: number) => active.delete(id)),
    isStarted: vi.fn((id: number) => active.has(id)),
  }
}

describe('createSleepBlocker', () => {
  it('stays idle when disabled even while tasks run', () => {
    const backend = makeBackend()
    let busy = false
    let notify: ((next: boolean) => void) | undefined

    const controller = createSleepBlocker({
      backend,
      isEnabled: () => false,
      isBusy: () => busy,
      onBusyChange: (listener) => {
        notify = listener

        return () => {
          notify = undefined
        }
      },
    })

    busy = true
    notify?.(true)

    expect(backend.start).not.toHaveBeenCalled()
    expect(backend.active.size).toBe(0)

    controller.dispose()
  })

  it('starts prevent-app-suspension while enabled and busy, and stops when idle or toggled off', () => {
    const backend = makeBackend()
    let enabled = true
    let busy = false
    let notify: ((next: boolean) => void) | undefined

    const controller = createSleepBlocker({
      backend,
      isEnabled: () => enabled,
      isBusy: () => busy,
      onBusyChange: (listener) => {
        notify = listener

        return () => {
          notify = undefined
        }
      },
    })

    expect(backend.start).not.toHaveBeenCalled()

    busy = true
    notify?.(true)
    expect(backend.start).toHaveBeenCalledTimes(1)
    expect(backend.start).toHaveBeenCalledWith('prevent-app-suspension')
    expect(backend.active.size).toBe(1)

    // Syncing again while already holding a blocker does not leak a second id
    controller.sync()
    expect(backend.start).toHaveBeenCalledTimes(1)

    // Turning off mid-run releases the blocker immediately
    enabled = false
    controller.sync()
    expect(backend.stop).toHaveBeenCalledWith(1)
    expect(backend.active.size).toBe(0)

    // Turning back on mid-run re-acquires a blocker
    enabled = true
    controller.sync()
    expect(backend.start).toHaveBeenCalledTimes(2)
    expect(backend.active.size).toBe(1)

    // Going idle releases the blocker
    busy = false
    notify?.(false)
    expect(backend.stop).toHaveBeenCalledWith(2)
    expect(backend.active.size).toBe(0)

    controller.dispose()
  })

  it('releases the blocker and unsubscribes on dispose', () => {
    const backend = makeBackend()
    const unsubscribe = vi.fn()
    const controller = createSleepBlocker({
      backend,
      isEnabled: () => true,
      isBusy: () => true,
      onBusyChange: () => unsubscribe,
    })

    expect(backend.active.size).toBe(1)

    controller.dispose()

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(backend.active.size).toBe(0)

    controller.sync()
    expect(backend.start).toHaveBeenCalledTimes(1)
  })
})
