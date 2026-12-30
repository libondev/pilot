import { powerSaveBlocker } from 'electron'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { hasBusySessions, onBusyStateChange } from './chat-runtime.js'
import { logError } from './log.js'
import { currentSettings } from './settings-store.js'

type BlockerBackend = Pick<typeof powerSaveBlocker, 'start' | 'stop' | 'isStarted'>

export type SleepBlockerController = {
  sync: () => void
  stop: () => void
  dispose: () => void
}

export const createSleepBlocker = (
  options: {
    backend?: BlockerBackend
    isEnabled?: () => boolean
    isBusy?: () => boolean
    onBusyChange?: (listener: (busy: boolean) => void) => () => void
  } = {},
): SleepBlockerController => {
  const backend = options.backend ?? powerSaveBlocker
  const isEnabled =
    options.isEnabled ??
    (() => currentSettings()[settingsKeys.window.preventSleepWhileRunning] === true)
  const isBusy = options.isBusy ?? hasBusySessions
  const onBusyChange = options.onBusyChange ?? onBusyStateChange

  let blockerId: number | null = null
  let disposed = false

  const stop = () => {
    if (blockerId === null) {
      return
    }

    const id = blockerId
    blockerId = null

    try {
      if (backend.isStarted(id)) {
        backend.stop(id)
      }
    } catch (error) {
      logError('app', 'failed to stop power save blocker', error)
    }
  }

  const sync = () => {
    if (disposed) {
      return
    }

    if (isEnabled() && isBusy()) {
      if (blockerId !== null && backend.isStarted(blockerId)) {
        return
      }

      try {
        // `prevent-app-suspension` keeps the system awake for running tasks while letting the display dim.
        blockerId = backend.start('prevent-app-suspension')
      } catch (error) {
        blockerId = null
        logError('app', 'failed to start power save blocker', error)
      }

      return
    }

    stop()
  }

  const unsubscribe = onBusyChange(() => {
    sync()
  })

  sync()

  const dispose = () => {
    if (disposed) {
      return
    }

    disposed = true
    unsubscribe()
    stop()
  }

  return { sync, stop, dispose }
}

let controller: SleepBlockerController | null = null

export const registerSleepBlocker = () => {
  controller?.dispose()
  controller = createSleepBlocker()
}

export const syncSleepBlocker = () => {
  controller?.sync()
}

export const stopSleepBlocker = () => {
  controller?.dispose()
  controller = null
}
