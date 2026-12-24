import { ipcMain, shell } from 'electron'
import { closeSync, mkdirSync, openSync, renameSync, statSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { redactSecrets } from '../../shared/core/redact.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { dataPath } from '../../shared/storage/json-file.js'

/**
 * The app's own log, beside settings.json: still there tomorrow, when the user reports what went
 * wrong. Two megabytes and one rotated generation; redacted line by line, because the message of a
 * failed provider request can carry the key it was sent with.
 *
 * Nothing here is allowed to throw. A log that cannot be written must not become a second failure on
 * top of the one it was meant to record.
 */

const maxBytes = 2 * 1024 * 1024

const logFile = () => dataPath('logs/pilot.log')

const openLogFolder = () => {
  const folder = dirname(logFile())

  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
  } catch {
    // Opening the folder is the point; a failed mkdir shows up as a failed open
  }

  return shell.openPath(folder)
}

const rotateCheckMs = 2000
let logFd: number | undefined
let logFdFile = ''
let logDir = ''
let rotateCheckedAt = 0

const closeLog = () => {
  if (logFd !== undefined) {
    try {
      closeSync(logFd)
    } catch {
      // Closing a handle that is already gone has nothing left to fix
    }
  }

  logFd = undefined
  logFdFile = ''
}

const rotateIfFull = (file: string) => {
  const now = Date.now()

  if (now - rotateCheckedAt < rotateCheckMs) {
    return
  }

  rotateCheckedAt = now

  try {
    if (statSync(file).size < maxBytes) {
      return
    }
  } catch {
    // A log removed or unreadable is reopened under the same name
    closeLog()
    return
  }

  closeLog()
  renameSync(file, `${file}.1`)
}

const appendLine = (file: string, data: string) => {
  const dir = dirname(file)

  if (dir !== logDir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    logDir = dir
  }

  rotateIfFull(file)

  if (logFd === undefined || logFdFile !== file) {
    closeLog()
    logFd = openSync(file, 'a', 0o600)
    logFdFile = file
  }

  writeSync(logFd, data)
}

/**
 * The `cause` chain is where a wrapped failure keeps its reason — the SDKs raise their own error over
 * a network failure and only link the original underneath.
 */
const causesOf = (error: Error): string[] => {
  const lines: string[] = []
  let current: unknown = error.cause

  while (current instanceof Error && lines.length < 5) {
    lines.push(`caused by ${current.name}: ${current.message}`)
    current = (current as Error & { cause?: unknown }).cause
  }

  return lines
}

/** A stack is worth more than a sentence in a log; indented, so one entry stays one record. */
const textOf = (detail: unknown): string => {
  if (typeof detail === 'string') {
    return detail
  }

  if (detail instanceof Error) {
    return [messageOf(detail), detail.stack, ...causesOf(detail)].filter(Boolean).join('\n')
  }

  try {
    return JSON.stringify(detail) ?? String(detail)
  } catch {
    return String(detail)
  }
}

const write = (
  level: 'info' | 'warn' | 'error',
  scope: string,
  message: string,
  detail?: unknown,
) => {
  const reason = detail === undefined ? '' : ` — ${textOf(detail).replace(/\n/g, '\n    ')}`
  const line = `${new Date().toISOString()} ${level} [${scope}] ${redactSecrets(message)}${reason ? redactSecrets(reason) : ''}`

  // Mirrored, so a run from a terminal still shows it without opening the file
  if (level === 'error') {
    console.error(line)
  } else {
    console.info(line)
  }

  const file = logFile()

  try {
    appendLine(file, `${line}\n`)
  } catch {
    // A handle gone stale (removed directory, rotated file) gets one fresh open
    closeLog()

    try {
      appendLine(file, `${line}\n`)
    } catch {
      // Logging is a convenience; the caller's failure is already being handled
    }
  }
}

export const logInfo = (scope: string, message: string, detail?: unknown) =>
  write('info', scope, message, detail)

export const logWarn = (scope: string, message: string, detail?: unknown) =>
  write('warn', scope, message, detail)

export const logError = (scope: string, message: string, detail?: unknown) =>
  write('error', scope, message, detail)

/**
 * The renderer's half of the log: a failure it caught itself — a broken IPC call, an exception in a
 * component — would otherwise only exist in a console nobody opens in a packaged build.
 */
export const registerLogs = () => {
  ipcMain.handle(ipcChannels.log.openFolder, () => openLogFolder())

  // A component that throws on every render would otherwise write the same line thousands of times a
  // second; one repeat a second still tells the story.
  let lastMessage = ''
  let lastAt = 0

  ipcMain.on(ipcChannels.log.error, (_event, message: unknown, detail: unknown) => {
    const text = typeof message === 'string' ? message : 'unreported failure'
    const now = Date.now()

    if (text === lastMessage && now - lastAt < 1000) {
      return
    }

    lastMessage = text
    lastAt = now

    const shown = typeof detail === 'string' || isRecord(detail) ? detail : undefined

    logError('renderer', text, shown)
  })
}
