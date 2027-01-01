import type {
  ChatBackgroundChange,
  ChatBackgroundProcess,
  ChatBackgroundStatus,
} from '../../../shared/background/process.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import type { ProcessHandle } from '../workspace/types.js'
import { messageOf } from '../../../shared/core/guards.js'
import { localConnectionId } from '../../../shared/workspace/connections.js'
import { chatEnvironmentOf } from '../workspace/environment.js'
import { forwardRemoteUrl } from '../workspace/port-forward.js'
import { readWorkspaceConnection, workspaceBackend } from '../workspace/registry.js'

const localUrlPattern = /(https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})\b/gi

const maxLogChars = 64 * 1024
// Old chunks are trimmed in batches of this much: trimming to the exact cap on every chunk would copy
// the whole buffer per chunk.
const maxLogSlackChars = 8 * 1024
const logTailChars = 64
const maxOutputChars = 16 * 1024
const maxRunning = 8
const maxEntries = 20
const killGraceMs = 2000
const stopWaitMs = 10_000
const defaultStartGraceMs = 2000
const defaultStartSettleMs = 200
let startGraceMs = defaultStartGraceMs
let startSettleMs = defaultStartSettleMs

/** Widens the startup window so tests do not race a slow shell launch. */
export const setBackgroundStartWindowForTest = (window?: { graceMs: number; settleMs: number }) => {
  startGraceMs = window?.graceMs ?? defaultStartGraceMs
  startSettleMs = window?.settleMs ?? defaultStartSettleMs
}

// Built from the escape code so the pattern carries no control character of its own.
const ansiPattern = new RegExp(
  `${String.fromCharCode(27)}(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\u0007]*(?:\\u0007|\\\\))`,
  'g',
)
const stripAnsi = (text: string) => text.replace(ansiPattern, '')

const lastLocalUrl = (text: string): string | undefined => {
  let url: string | undefined

  for (const match of text.matchAll(localUrlPattern)) {
    url = `${(match[1] ?? 'http://').toLowerCase()}localhost:${match[2]}`
  }

  return url
}

/** The last local address the text names, under the host a browser on this machine can open. */
export const localUrlOf = (text: string): string | undefined => lastLocalUrl(stripAnsi(text))

type Entry = {
  info: ChatBackgroundProcess
  connectionId: ConnectionId
  remoteUrl?: string
  handle: ProcessHandle
  /** Output kept as chunks; the view trims to the cap, the buffer trims in slack-sized batches. */
  logParts: string[]
  logHead: number
  logChars: number
  /** The last characters of all output, the most a URL can span across a chunk boundary. */
  logTail: string
  stopping: boolean
  killTimer?: NodeJS.Timeout
  killPromise?: Promise<void>
  exited: Promise<void>
  sawOutput: () => void
}

const entries = new Map<string, Entry>()
const listeners = new Set<(change: ChatBackgroundChange) => void>()
let nextId = 1

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })

const deferred = () => {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })

  return { promise, resolve }
}

const publicInfo = (info: ChatBackgroundProcess): ChatBackgroundProcess => ({ ...info })

const entriesOf = (sessionId: string) =>
  [...entries.values()].filter((entry) => entry.info.sessionId === sessionId)

const emit = (sessionId: string) => {
  const change: ChatBackgroundChange = { sessionId, processes: listBackground(sessionId) }

  for (const listener of listeners) {
    listener(change)
  }
}

export const onBackgroundChanged = (listener: (change: ChatBackgroundChange) => void) => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export const listBackground = (sessionId: string): ChatBackgroundProcess[] =>
  entriesOf(sessionId)
    .map((entry) => publicInfo(entry.info))
    .sort(
      (left, right) =>
        Number(right.status === 'running') - Number(left.status === 'running') ||
        right.startedAt - left.startedAt,
    )

export const runningBackgroundConnections = (): Set<ConnectionId> =>
  new Set(
    [...entries.values()]
      .filter((entry) => entry.info.status === 'running')
      .map((entry) => entry.connectionId),
  )

const logTextOf = (entry: Entry) => {
  const text = entry.logParts.slice(entry.logHead).join('')

  return text.length > maxLogChars ? text.slice(-maxLogChars) : text
}

const appendLog = (entry: Entry, chunk: Buffer) => {
  const text = stripAnsi(chunk.toString('utf-8')).replace(/\r\n?/g, '\n')

  if (!text) {
    return
  }

  // A URL never exceeds the tail carried over, so rescanning the whole log each chunk is wasted
  const tail = entry.logTail
  entry.logParts.push(text)
  entry.logChars += text.length
  entry.logTail = (tail + text).slice(-logTailChars)
  entry.sawOutput()

  if (entry.logChars > maxLogChars + maxLogSlackChars) {
    let drop = entry.logChars - maxLogChars

    while (drop > 0 && entry.logHead < entry.logParts.length) {
      const part = entry.logParts[entry.logHead]!

      if (part.length <= drop) {
        drop -= part.length
        entry.logParts[entry.logHead] = ''
        entry.logHead += 1
        continue
      }

      entry.logParts[entry.logHead] = part.slice(drop)
      drop = 0
    }

    entry.logChars = maxLogChars

    if (entry.logHead > 64 && entry.logHead * 2 > entry.logParts.length) {
      entry.logParts = entry.logParts.slice(entry.logHead)
      entry.logHead = 0
    }
  }

  if (entry.info.status !== 'running') {
    return
  }

  const url = lastLocalUrl(tail + text)

  if (!url) {
    return
  }

  const localForwarding =
    entry.info.environment.kind === 'local' || entry.info.environment.kind === 'wsl'

  if (localForwarding) {
    if (url !== entry.info.url) {
      entry.info.url = url
      emit(entry.info.sessionId)
    }

    return
  }

  if (url === entry.remoteUrl) {
    return
  }

  entry.remoteUrl = url

  const connection = readWorkspaceConnection(entry.connectionId)

  if (!connection || (connection.kind !== 'ssh' && connection.kind !== 'codespace')) {
    return
  }

  void forwardRemoteUrl(connection, url)
    .then((localUrl) => {
      if (!entries.has(entry.info.id) || entry.remoteUrl !== url) {
        return
      }

      if (entry.info.url !== localUrl) {
        entry.info.url = localUrl
        emit(entry.info.sessionId)
      }
    })
    .catch(() => undefined)
}

const tailText = (text: string, lines: number) => {
  const all = text.split('\n')

  if (all.at(-1) === '') {
    all.pop()
  }

  const tail = all.slice(-lines).join('\n')

  return tail.length > maxOutputChars ? tail.slice(-maxOutputChars) : tail
}

const killEntry = (entry: Entry, signal: 'TERM' | 'KILL' = 'TERM') => {
  if (!entry.killPromise) {
    entry.killPromise = entry.handle
      .kill(signal)
      .catch(() => undefined)
      .finally(() => {
        entry.killPromise = undefined
      })
  }

  if (signal === 'TERM' && !entry.killTimer) {
    entry.killTimer = setTimeout(() => {
      entry.killTimer = undefined

      if (entry.info.status === 'running') {
        killEntry(entry, 'KILL')
      }
    }, killGraceMs)
    entry.killTimer.unref?.()
  }
}

type StartInput = {
  sessionId: string
  command: string
  cwd: string
  connectionId?: ConnectionId
  env?: Record<string, string>
}

export const startBackground = async ({
  sessionId,
  command,
  cwd,
  connectionId = localConnectionId,
  env = {},
}: StartInput): Promise<{ process: ChatBackgroundProcess; output: string }> => {
  const sessionEntries = entriesOf(sessionId)

  if (sessionEntries.filter((entry) => entry.info.status === 'running').length >= maxRunning) {
    throw new Error(
      `This conversation already has ${maxRunning} background processes running. Stop one with the background tool first.`,
    )
  }

  let remove = sessionEntries.length - maxEntries + 1
  const stale = sessionEntries
    .filter((entry) => entry.info.status !== 'running')
    .sort((left, right) => left.info.startedAt - right.info.startedAt)

  for (const entry of stale) {
    if (remove-- <= 0) {
      break
    }

    entries.delete(entry.info.id)
  }

  const backend = workspaceBackend(connectionId)
  let handle: ProcessHandle

  try {
    handle = await backend.exec.spawn(connectionId, {
      cwd,
      mode: 'bash-login',
      command,
      env,
    })
  } catch (error) {
    throw new Error(`Could not start background process: ${messageOf(error)}`)
  }

  const id = `bg-${nextId++}`
  const exit = deferred()
  const first = deferred()
  const info: ChatBackgroundProcess = {
    id,
    sessionId,
    command,
    cwd,
    status: 'running',
    startedAt: Date.now(),
    environment: chatEnvironmentOf(connectionId, cwd),
  }
  const entry: Entry = {
    info,
    connectionId,
    handle,
    logParts: [],
    logHead: 0,
    logChars: 0,
    logTail: '',
    stopping: false,
    exited: exit.promise,
    sawOutput: first.resolve,
  }
  let settled = false

  const finish = (status?: ChatBackgroundStatus) => {
    if (settled) {
      return
    }

    settled = true
    info.endedAt = Date.now()
    info.status = status ?? (entry.stopping ? 'stopped' : 'exited')

    if (entry.killTimer) {
      clearTimeout(entry.killTimer)
    }

    exit.resolve()
    emit(sessionId)
  }

  entries.set(id, entry)
  const unsubscribe = handle.onOutput((_stream, chunk) => appendLog(entry, chunk))

  void handle
    .wait()
    .then((result) => {
      unsubscribe()
      info.exitCode = result.exitCode ?? undefined
      const timer = setTimeout(() => finish(), 50)
      timer.unref?.()
    })
    .catch(() => {
      unsubscribe()
      finish('failed')
    })

  info.pid = handle.pid ?? undefined
  emit(sessionId)

  // Return once output appears so a starting server stays responsive; the settle window still
  // catches a command that prints an error and exits at once. Silent processes wait out the grace.
  const outputFirst = await Promise.race([
    exit.promise.then(() => false),
    first.promise.then(() => true),
    delay(startGraceMs).then(() => false),
  ])

  if (outputFirst) {
    await Promise.race([exit.promise, delay(startSettleMs)])
  }

  return { process: publicInfo(info), output: logTextOf(entry) }
}

const entryOf = (id: string, sessionId?: string) => {
  const entry = entries.get(id)

  if (!entry || (sessionId !== undefined && entry.info.sessionId !== sessionId)) {
    throw new Error(`Unknown background process: ${id}`)
  }

  return entry
}

const stopEntry = async (entry: Entry) => {
  if (entry.info.status !== 'running') {
    return
  }

  if (!entry.stopping) {
    entry.stopping = true
    killEntry(entry, 'TERM')
  }

  await Promise.race([entry.exited, delay(stopWaitMs)])
}

const stopEntries = async (list: Entry[]) => {
  await Promise.all(list.map(stopEntry))

  for (const entry of list) {
    if (entry.info.status !== 'running') {
      entries.delete(entry.info.id)
    }
  }
}

export const outputBackground = (
  id: string,
  options: { sessionId?: string; lines?: number } = {},
): { process: ChatBackgroundProcess; output: string } => {
  const entry = entryOf(id, options.sessionId)
  const lines = Math.min(Math.max(Math.trunc(options.lines ?? 80), 1), 500)

  return { process: publicInfo(entry.info), output: tailText(logTextOf(entry), lines) }
}

export const stopBackground = async (
  id: string,
  sessionId?: string,
): Promise<ChatBackgroundProcess> => {
  const entry = entryOf(id, sessionId)

  await stopEntry(entry)

  return publicInfo(entry.info)
}

export const stopSessionBackground = async (sessionId: string) => {
  await stopEntries(entriesOf(sessionId))
  emit(sessionId)
}

export const stopAllBackground = () => stopEntries([...entries.values()])

/** One line per running process, for the model's next turn; empty when nothing runs. */
export const backgroundReminderOf = (sessionId: string): string => {
  const lines = listBackground(sessionId)
    .filter((process) => process.status === 'running')
    .map((process) => {
      const url = entries.get(process.id)?.remoteUrl ?? process.url

      return `- ${process.id}: ${process.command}${url ? ` — ${url}` : ''}`
    })

  if (!lines.length) {
    return ''
  }

  return [
    'Background processes started in this conversation are still running:',
    ...lines,
    'Reuse a running URL instead of starting another instance, and stop any you no longer need with the background tool.',
  ].join('\n')
}
