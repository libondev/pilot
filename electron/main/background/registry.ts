import type {
  ChatBackgroundChange,
  ChatBackgroundProcess,
  ChatBackgroundStatus,
} from '../../../shared/background/process.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { messageOf } from '../../../shared/core/guards.js'
import { bashSpawnOf } from '../tools/bash-windows.js'

const localUrlPattern = /(https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})\b/gi

const maxLogChars = 64 * 1024
const maxOutputChars = 16 * 1024
const maxRunning = 8
const maxEntries = 20
const killGraceMs = 2000
const stopWaitMs = 3000
const startGraceMs = 2000
const startSettleMs = 200

// Built from the escape code so the pattern carries no control character of its own.
const ansiPattern = new RegExp(
  `${String.fromCharCode(27)}(?:\\[[0-?]*[ -/]*[@-~]|\\][^\\u0007]*(?:\\u0007|\\\\))`,
  'g',
)
const stripAnsi = (text: string) => text.replace(ansiPattern, '')

/** The last local address the text names, under the host a browser on this machine can open. */
export const localUrlOf = (text: string): string | undefined => {
  let url: string | undefined

  for (const match of stripAnsi(text).matchAll(localUrlPattern)) {
    url = `${(match[1] ?? 'http://').toLowerCase()}localhost:${match[2]}`
  }

  return url
}

type Entry = {
  info: ChatBackgroundProcess
  child: ChildProcess
  log: string
  stopping: boolean
  killTimer?: NodeJS.Timeout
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

const appendLog = (entry: Entry, chunk: Buffer) => {
  const text = stripAnsi(chunk.toString('utf-8')).replace(/\r\n?/g, '\n')

  if (!text) {
    return
  }

  entry.log = (entry.log + text).slice(-maxLogChars)
  entry.sawOutput()

  if (entry.info.status === 'running') {
    const url = localUrlOf(entry.log)

    if (url && url !== entry.info.url) {
      entry.info.url = url
      emit(entry.info.sessionId)
    }
  }
}

const tailText = (text: string, lines: number) => {
  const all = text.split('\n')

  if (all.at(-1) === '') {
    all.pop()
  }

  const tail = all.slice(-lines).join('\n')

  return tail.length > maxOutputChars ? tail.slice(-maxOutputChars) : tail
}

const signalTree = (pid: number, child: ChildProcess, signal: NodeJS.Signals) => {
  if (process.platform === 'win32') {
    const killer = spawn(
      `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\taskkill.exe`,
      ['/F', '/T', '/PID', String(pid)],
      { windowsHide: true, stdio: 'ignore' },
    )

    killer.once('error', () => child.kill())

    return
  }

  try {
    process.kill(-pid, signal)
  } catch {
    child.kill(signal)
  }
}

const killEntry = (entry: Entry) => {
  const pid = entry.child.pid

  if (!pid) {
    return
  }

  signalTree(pid, entry.child, 'SIGTERM')

  if (process.platform !== 'win32') {
    entry.killTimer = setTimeout(() => signalTree(pid, entry.child, 'SIGKILL'), killGraceMs)
    entry.killTimer.unref?.()
  }
}

type StartInput = {
  sessionId: string
  command: string
  cwd: string
  env?: Record<string, string>
}

export const startBackground = async ({
  sessionId,
  command,
  cwd,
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

  const invocation = bashSpawnOf(command, env)
  let child: ChildProcess

  try {
    child = spawn(invocation.shell, invocation.args, {
      cwd,
      env: invocation.env,
      detached: process.platform !== 'win32',
      stdio: [invocation.stdinCommand !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  } catch (error) {
    throw new Error(`Could not start background process: ${messageOf(error)}`)
  }

  if (invocation.stdinCommand !== undefined) {
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(invocation.stdinCommand)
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
  }
  const entry: Entry = {
    info,
    child,
    log: '',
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
  child.stdout?.on('data', (chunk: Buffer) => appendLog(entry, chunk))
  child.stderr?.on('data', (chunk: Buffer) => appendLog(entry, chunk))
  child.once('error', () => finish('failed'))
  child.once('exit', (code) => {
    info.exitCode = code ?? undefined
    const timer = setTimeout(finish, 50)
    timer.unref?.()
  })
  child.once('close', () => finish())

  try {
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
  } catch (error) {
    entries.delete(id)
    emit(sessionId)
    throw new Error(`Could not start background process: ${messageOf(error)}`)
  }

  info.pid = child.pid ?? undefined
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

  return { process: publicInfo(info), output: entry.log }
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
    killEntry(entry)
  }

  await Promise.race([entry.exited, delay(stopWaitMs)])
}

const stopEntries = async (list: Entry[]) => {
  await Promise.all(list.map(stopEntry))

  for (const entry of list) {
    entries.delete(entry.info.id)
  }
}

export const outputBackground = (
  id: string,
  options: { sessionId?: string; lines?: number } = {},
): { process: ChatBackgroundProcess; output: string } => {
  const entry = entryOf(id, options.sessionId)
  const lines = Math.min(Math.max(Math.trunc(options.lines ?? 80), 1), 500)

  return { process: publicInfo(entry.info), output: tailText(entry.log, lines) }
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
    .map(
      (process) => `- ${process.id}: ${process.command}${process.url ? ` — ${process.url}` : ''}`,
    )

  if (!lines.length) {
    return ''
  }

  return [
    'Background processes started in this conversation are still running:',
    ...lines,
    'Reuse a running URL instead of starting another instance, and stop any you no longer need with the background tool.',
  ].join('\n')
}
