import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'

export const killProcessTree = (child: ChildProcess, signal: 'TERM' | 'KILL' = 'TERM'): void => {
  const pid = child.pid

  if (!pid) {
    child.kill(signal === 'KILL' ? 'SIGKILL' : 'SIGTERM')
    return
  }

  if (process.platform === 'win32') {
    const killer = spawn(
      `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\taskkill.exe`,
      ['/F', '/T', '/PID', String(pid)],
      { windowsHide: true, stdio: 'ignore' },
    )

    killer.once('error', () => child.kill())

    return
  }

  const nativeSignal = signal === 'KILL' ? 'SIGKILL' : 'SIGTERM'

  try {
    process.kill(-pid, nativeSignal)
  } catch {
    try {
      child.kill(nativeSignal)
    } catch {
      // Already gone.
    }
  }
}
