import type { AgentUiCall, AgentUiInput, AgentUiMethod } from '../../shared/ipc/agent-ui.js'
import { BrowserWindow, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'

const readTimeout = 10_000
const runMargin = 5_000
const maxActTimeout = 300_000

type Waiting = {
  resolve: (data: unknown) => void
  reject: (error: Error) => void
  cleanup: () => void
}

const waiting = new Map<string, Waiting>()

export const registerAgentUi = () => {
  ipcMain.on(ipcChannels.ui.reply, (_event, reply: unknown) => {
    if (!isRecord(reply) || typeof reply.id !== 'string') {
      return
    }

    const entry = waiting.get(reply.id)

    if (!entry) {
      return
    }

    entry.cleanup()

    if (reply.ok === true) {
      entry.resolve(reply.data)
    } else {
      entry.reject(
        new Error(typeof reply.error === 'string' ? reply.error : 'The page could not answer.'),
      )
    }
  })
}

const pageWindow = () =>
  BrowserWindow.getAllWindows().find(
    (window) => !window.isDestroyed() && !window.webContents.isDestroyed(),
  )

export const callAgentUi = (
  method: AgentUiMethod,
  input: AgentUiInput,
  timeout?: number,
  signal?: AbortSignal,
) => {
  const target = pageWindow()

  if (!target) {
    return Promise.reject(
      new Error(
        'Pilot has no window open, so there is no page to read. This only works in the desktop app.',
      ),
    )
  }

  if (signal?.aborted) {
    return Promise.reject(new Error('Cancelled.'))
  }

  const budget = Math.min(Math.max(1, input.timeout ?? 30_000), maxActTimeout)
  const effectiveTimeout = Math.min(
    Math.max(1, timeout ?? (method === 'act' ? budget + runMargin : readTimeout)),
    maxActTimeout + runMargin,
  )
  const id = randomUUID()
  const call: AgentUiCall = {
    id,
    method,
    input: method === 'act' ? { ...input, timeout: budget } : input,
  }

  return new Promise<unknown>((resolve, reject) => {
    const cleanup = () => {
      waiting.delete(id)
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      reject(new Error('Cancelled.'))
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`The page did not answer "${method}" within ${effectiveTimeout / 1000}s.`))
    }, effectiveTimeout)

    signal?.addEventListener('abort', onAbort, { once: true })
    waiting.set(id, { resolve, reject, cleanup })
    target.webContents.send(ipcChannels.ui.call, call)
  })
}
