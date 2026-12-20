import type { ChildProcess } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { RemoteError } from './protocol.js'

/** The process carrying helper protocol frames; WSL and SSH differ only in how it is launched. */
export type HelperTransport = {
  label: string
  stdin: Writable
  stdout: Readable
  stderr: Readable
  pid: number | null
  kill: (signal?: NodeJS.Signals) => void
  exited: Promise<{ code: number | null; signal: string | null }>
}

export const childTransport = (child: ChildProcess, label: string): HelperTransport => {
  const stdin = child.stdin
  const stdout = child.stdout
  const stderr = child.stderr

  if (!stdin || !stdout || !stderr) {
    throw new RemoteError('protocol', `${label}: helper process was spawned without stdio pipes`)
  }

  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    let settled = false
    const finish = (code: number | null, signal: string | null) => {
      if (settled) {
        return
      }

      settled = true
      resolve({ code, signal })
    }

    child.once('close', (code, signal) => finish(code, signal ?? null))
    child.once('error', () => finish(null, null))
  })

  return {
    label,
    stdin,
    stdout,
    stderr,
    pid: child.pid ?? null,
    kill: (signal = 'SIGTERM') => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal)
      }
    },
    exited,
  }
}
