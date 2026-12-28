import { describe, expect, it } from 'vite-plus/test'
import {
  collectDescendantWinPids,
  parsePsTable,
  parseWin32ProcessTable,
  parseWmicProcessTable,
} from './process-tree.js'

describe('parsePsTable', () => {
  it('parses standard Git Bash ps -efl rows and rows with a leading state flag', () => {
    const output = [
      '      PID    PPID    PGID     WINPID   TTY         UID    STIME COMMAND',
      '     1343       1    1343      33304  cons0     197609 17:25:53 /usr/bin/bash',
      'I    1772    1343    1772      29592  cons0     197609 18:05:58 /c/Program Files/Volta/npm',
      'S    2441    2437    2437      14044  ?         197609 18:13:45 /d/node/node',
    ].join('\n')

    expect(parsePsTable(output)).toEqual([
      { pid: 1343, ppid: 1, winpid: 33304 },
      { pid: 1772, ppid: 1343, winpid: 29592 },
      { pid: 2441, ppid: 2437, winpid: 14044 },
    ])
  })
})

describe('parseWin32ProcessTable', () => {
  it('parses valid pid/ppid pairs and ignores blank or malformed lines', () => {
    const output = ['4 0', '', 'not-a-row', '1000 500', '2000 1000', '0 1'].join('\r\n')

    expect(parseWin32ProcessTable(output)).toEqual([
      { pid: 4, ppid: 0 },
      { pid: 1000, ppid: 500 },
      { pid: 2000, ppid: 1000 },
    ])
  })
})

describe('parseWmicProcessTable', () => {
  it('parses CSV rows and ignores the header and malformed lines', () => {
    const output = [
      'Node,ParentProcessId,ProcessId',
      'MACHINE,0,0',
      'MACHINE,500,1000',
      '',
      'garbage',
      'MACHINE,1000,2000',
    ].join('\r\n')

    expect(parseWmicProcessTable(output)).toEqual([
      { pid: 1000, ppid: 500 },
      { pid: 2000, ppid: 1000 },
    ])
  })
})

describe('collectDescendantWinPids', () => {
  it('walks multi-level Win32 trees leaves-first and excludes the root', () => {
    const win32 = [
      { pid: 100, ppid: 1 },
      { pid: 200, ppid: 100 },
      { pid: 300, ppid: 200 },
      { pid: 400, ppid: 300 },
      { pid: 999, ppid: 55 },
    ]

    expect(collectDescendantWinPids(100, win32, [])).toEqual([400, 300, 200])
  })

  it('follows cross-runtime Win32 -> Cygwin exec -> native Win32 chains', () => {
    // 1000 (bin/bash.exe) -> 2000 (usr/bin/bash.exe) -> Cygwin exec 3000 (broken Win32 ppid)
    // -> native Win32 server 4408 -> child 4409
    const win32 = [
      { pid: 1000, ppid: 50 },
      { pid: 2000, ppid: 1000 },
      { pid: 3000, ppid: 99999 },
      { pid: 4408, ppid: 3000 },
      { pid: 4409, ppid: 4408 },
    ]
    const cygwin = [
      { pid: 10, ppid: 1, winpid: 2000 },
      { pid: 20, ppid: 10, winpid: 3000 },
    ]

    expect(collectDescendantWinPids(1000, win32, cygwin)).toEqual([4409, 4408, 3000, 2000])
  })

  it('handles cyclic parent pointers without looping', () => {
    const win32 = [
      { pid: 10, ppid: 20 },
      { pid: 20, ppid: 10 },
    ]
    const cygwin = [
      { pid: 1, ppid: 2, winpid: 10 },
      { pid: 2, ppid: 1, winpid: 20 },
    ]

    expect(collectDescendantWinPids(10, win32, cygwin)).toEqual([20])
  })
})
