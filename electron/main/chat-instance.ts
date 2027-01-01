import { randomUUID } from 'node:crypto'
import process from 'node:process'
import {
  heartbeatInstance,
  registerInstance,
  unregisterInstance,
} from '../../shared/chat/chat-lease.js'
import { logError } from './log.js'

/**
 * This process's identity in the shared database: every run lease names its owner, so another instance
 * reading the database can tell a crashed run from one that is still streaming here.
 */
const id = randomUUID()

/** Short against the store's stale threshold, so a live process is never mistaken for a dead one. */
const heartbeatMs = 30_000

let timer: ReturnType<typeof setInterval> | undefined

export const instanceId = () => id

export const startInstance = () => {
  registerInstance(id, process.pid)
  timer = setInterval(() => {
    try {
      heartbeatInstance(id)
    } catch (error) {
      logError('chat', 'failed to refresh the instance heartbeat', error)
    }
  }, heartbeatMs)
  timer.unref()
}

export const stopInstance = () => {
  clearInterval(timer)
  timer = undefined
  unregisterInstance(id)
}
