import type { ChildProcess } from 'node:child_process'
import { execFile, spawn } from 'node:child_process'

type CygwinProcess = {
  pid: number
  ppid: number
  winpid: number
}

const systemExe = (name: string) => `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\${name}`

const readQuiet = (file: string, args: string[], timeoutMs: number): Promise<string> =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        resolve(error ? '' : stdout)
      },
    )
  })

const parsePsTable = (stdout: string): CygwinProcess[] => {
  const rows: CygwinProcess[] = []

  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\S+)\s+/)

    if (match) {
      rows.push({ pid: Number(match[1]), ppid: Number(match[2]), winpid: Number(match[4]) })
    }
  }

  return rows
}

const windowsChildPids = async (pid: number): Promise<number[]> => {
  const script = `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}").ProcessId`
  const stdout = await readQuiet(
    systemExe('WindowsPowerShell\\v1.0\\powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    3000,
  )

  return stdout
    .split(/\s+/)
    .map(Number)
    .filter((value) => Number.isInteger(value) && value > 0)
}

/**
 * Git Bash's Cygwin runtime emulates exec by starting a new Windows process and letting the old one
 * exit, so a command's descendants lose their Windows parent chain and `taskkill /T` misses them.
 * Cygwin's own process table still has the tree; its WINPIDs are what taskkill needs.
 */
const cygwinDescendantWinPids = async (shell: string, spawnedPid: number): Promise<number[]> => {
  const [childPids, psOutput] = await Promise.all([
    windowsChildPids(spawnedPid),
    readQuiet(shell, ['-c', 'ps -efl'], 3000),
  ])
  const table = parsePsTable(psOutput)

  if (!table.length) {
    return []
  }

  const roots = new Set([spawnedPid, ...childPids])
  const byParent = new Map<number, CygwinProcess[]>()

  for (const row of table) {
    const children = byParent.get(row.ppid) ?? []

    children.push(row)
    byParent.set(row.ppid, children)
  }

  const winPids: number[] = []
  const seen = new Set<number>()
  const visit = (row: CygwinProcess) => {
    if (seen.has(row.pid)) {
      return
    }

    seen.add(row.pid)
    winPids.push(row.winpid)

    for (const child of byParent.get(row.pid) ?? []) {
      visit(child)
    }
  }

  for (const row of table) {
    if (roots.has(row.winpid)) {
      visit(row)
    }
  }

  return winPids
}

const taskkill = (pid: number): Promise<boolean> =>
  new Promise((resolve) => {
    const killer = spawn(systemExe('taskkill.exe'), ['/F', '/T', '/PID', String(pid)], {
      windowsHide: true,
      stdio: 'ignore',
    })

    killer.once('error', () => resolve(false))
    killer.once('exit', (code) => resolve(code === 0))
  })

/** `bashShell` names the Git Bash a `bash-login` process runs in, whose Cygwin tree needs its own walk. */
export const killProcessTree = async (
  child: ChildProcess,
  signal: 'TERM' | 'KILL' = 'TERM',
  bashShell?: string,
): Promise<void> => {
  const pid = child.pid

  if (!pid) {
    child.kill(signal === 'KILL' ? 'SIGKILL' : 'SIGTERM')
    return
  }

  if (process.platform === 'win32') {
    const extra = bashShell ? await cygwinDescendantWinPids(bashShell, pid) : []
    const targets = [...new Set([pid, ...extra])]
    const results = await Promise.all(targets.map(taskkill))

    if (!results[0]) {
      try {
        child.kill()
      } catch {
        // Already gone.
      }
    }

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
