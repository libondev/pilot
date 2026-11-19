import type { AgentUiCall, AgentUiInput, AgentUiMethod } from '../../shared/ipc/agent-ui.js'
import { BrowserWindow, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { ipcChannels } from '../../shared/ipc/channels.js'

/**
 * The main process's end of `pilot_ui`. A tool cannot read a Vue component, so the question is sent
 * to the page and the answer comes back on `ui:reply`, matched by id.
 *
 * The window is looked up per call rather than captured: a window closed and reopened must answer
 * with the page it has now, and a run that outlives the window gets an error instead of a hang.
 */

/** A page answers in a render, so a read that takes this long means the page is gone or stuck. */
const readTimeout = 10_000

/** A run of steps is slower than a read by its own budget, which the caller adds to this. */
const runMargin = 5_000

type Waiting = {
  resolve: (data: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const waiting = new Map<string, Waiting>()

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export const registerAgentUi = () => {
  ipcMain.on(ipcChannels.ui.reply, (_event, reply: unknown) => {
    if (!isRecord(reply) || typeof reply.id !== 'string') {
      return
    }

    const entry = waiting.get(reply.id)

    if (!entry) {
      return
    }

    waiting.delete(reply.id)
    clearTimeout(entry.timer)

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
  timeout = method === 'act' ? (input.timeout ?? 30_000) + runMargin : readTimeout,
) => {
  const target = pageWindow()

  if (!target) {
    return Promise.reject(
      new Error(
        'Pilot has no window open, so there is no page to read. This only works in the desktop app.',
      ),
    )
  }

  const id = randomUUID()
  const call: AgentUiCall = { id, method, input }

  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id)
      reject(new Error(`The page did not answer "${method}" within ${timeout / 1000}s.`))
    }, timeout)

    waiting.set(id, { resolve, reject, timer })
    target.webContents.send(ipcChannels.ui.call, call)
  })
}
