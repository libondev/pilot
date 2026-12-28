import type { ChildProcess } from 'node:child_process'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

type CygwinProcess = {
  pid: number
  ppid: number
  winpid: number
}

type Win32Process = {
  pid: number
  ppid: number
}

const systemExe = (name: string) => `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\${name}`

const readQuiet = (file: string, args: string[], timeoutMs: number): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        resolve(error ? null : stdout)
      },
    )
  })

/** CSV rows are `node,parentPid,pid`; the header line and non-numeric rows are skipped. */
export const parseWmicProcessTable = (stdout: string): Win32Process[] => {
  const rows: Win32Process[] = []

  for (const line of stdout.split(/\r?\n/)) {
    const fields = line.trim().split(',')

    if (fields.length < 3) {
      continue
    }

    const ppid = Number(fields[fields.length - 2])
    const pid = Number(fields[fields.length - 1])

    if (Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid) && ppid >= 0) {
      rows.push({ pid, ppid })
    }
  }

  return rows
}

/** Parses Cygwin `ps -efl` rows, tolerating an optional leading single-letter state column. */
export const parsePsTable = (stdout: string): CygwinProcess[] => {
  const rows: CygwinProcess[] = []

  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(
      /^\s*(?:[A-Z]\s+)?(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\S+)\s+/,
    )

    if (match) {
      rows.push({ pid: Number(match[1]), ppid: Number(match[2]), winpid: Number(match[4]) })
    }
  }

  return rows
}

export const parseWin32ProcessTable = (stdout: string): Win32Process[] => {
  const rows: Win32Process[] = []

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()

    if (!trimmed) {
      continue
    }

    const match = trimmed.match(/^(\d+)\s+(\d+)$/)

    if (!match) {
      continue
    }

    const pid = Number(match[1])
    const ppid = Number(match[2])

    if (Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid) && ppid >= 0) {
      rows.push({ pid, ppid })
    }
  }

  return rows
}

const windowsProcessTable = async (): Promise<Win32Process[]> => {
  // wmic answers in a fraction of the time PowerShell takes to start; it is a legacy tool, so a
  // missing or failed one falls back to the CIM query. A timeout must not look like an empty table:
  // the kill walks this tree, and losing it leaves children running.
  const fast = await readQuiet(
    systemExe('wbem\\wmic.exe'),
    ['process', 'get', 'ProcessId,ParentProcessId', '/format:csv'],
    10_000,
  )

  if (fast !== null) {
    const rows = parseWmicProcessTable(fast)

    if (rows.length) {
      return rows
    }
  }

  const script =
    'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'
  const stdout = await readQuiet(
    systemExe('WindowsPowerShell\\v1.0\\powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    20_000,
  )

  return stdout === null ? [] : parseWin32ProcessTable(stdout)
}

// Git Bash may live in `bin/bash.exe` (wrapper) or `usr/bin/bash.exe`, while `ps.exe` lives in
// `usr/bin`; non-login `bash -c ps` fails whenever `usr/bin` is absent from Windows PATH.
const findPsExe = (shell: string): string | null => {
  const dir = dirname(shell)
  const candidates = [join(dir, 'ps.exe'), resolve(dir, '..', 'usr', 'bin', 'ps.exe')]

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate
    }
  }

  return null
}

/**
 * Git Bash's Cygwin runtime emulates exec by starting a new Windows process and letting the old one
 * exit, so a command's descendants lose their Windows parent chain and `taskkill /T` misses them.
 * Cygwin's own process table still has the tree; its WINPIDs are what taskkill needs.
 */
const readCygwinPsTable = async (shell: string): Promise<CygwinProcess[]> => {
  const psExe = findPsExe(shell)
  const stdout = psExe
    ? await readQuiet(psExe, ['-efl'], 10_000)
    : await readQuiet(shell, ['-lc', 'ps -efl'], 10_000)

  return stdout === null ? [] : parsePsTable(stdout)
}

/**
 * Walks Win32 and Cygwin parent links together so descendants that crossed a Cygwin `exec`
 * boundary or spawned further native Windows children are all found. Returns leaves first,
 * excluding `rootPid`.
 */
export const collectDescendantWinPids = (
  rootPid: number,
  win32: readonly Win32Process[],
  cygwin: readonly CygwinProcess[],
): number[] => {
  const winChildren = new Map<number, number[]>()

  for (const row of win32) {
    const list = winChildren.get(row.ppid)

    if (list) {
      list.push(row.pid)
    } else {
      winChildren.set(row.ppid, [row.pid])
    }
  }

  const cygByWinPid = new Map<number, CygwinProcess[]>()
  const cygChildren = new Map<number, CygwinProcess[]>()

  for (const row of cygwin) {
    const byWin = cygByWinPid.get(row.winpid)

    if (byWin) {
      byWin.push(row)
    } else {
      cygByWinPid.set(row.winpid, [row])
    }

    const byParent = cygChildren.get(row.ppid)

    if (byParent) {
      byParent.push(row)
    } else {
      cygChildren.set(row.ppid, [row])
    }
  }

  const seenWin = new Set<number>([rootPid])
  const seenCyg = new Set<number>()
  const queue: number[] = [rootPid]
  const order: number[] = []

  const enqueueWin = (winPid: number) => {
    if (winPid > 0 && !seenWin.has(winPid)) {
      seenWin.add(winPid)
      queue.push(winPid)
      order.push(winPid)
    }
  }

  const walkCygwin = (row: CygwinProcess) => {
    if (seenCyg.has(row.pid)) {
      return
    }

    seenCyg.add(row.pid)
    enqueueWin(row.winpid)

    for (const child of cygChildren.get(row.pid) ?? []) {
      walkCygwin(child)
    }
  }

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index]!

    for (const childPid of winChildren.get(current) ?? []) {
      enqueueWin(childPid)
    }

    for (const cygRow of cygByWinPid.get(current) ?? []) {
      walkCygwin(cygRow)
    }
  }

  return order.reverse()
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
    // Only Cygwin/Git Bash `exec` breaks the Win32 parent chain; pure Win32 trees are handled
    // directly by `taskkill /F /T` without paying a PowerShell CIM scan.
    if (bashShell) {
      const [win32, cygwin] = await Promise.all([
        windowsProcessTable(),
        readCygwinPsTable(bashShell),
      ])
      const descendants = collectDescendantWinPids(pid, win32, cygwin)

      if (descendants.length) {
        await Promise.all(descendants.map(taskkill))
      }
    }

    const rootKilled = await taskkill(pid)

    if (!rootKilled) {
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
