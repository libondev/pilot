import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import {
  backgroundReminderOf,
  listBackground,
  localUrlOf,
  onBackgroundChanged,
  outputBackground,
  setBackgroundStartWindowForTest,
  startBackground,
  stopAllBackground,
  stopBackground,
} from './registry.js'

const cwd = process.cwd()

const waitFor = async (check: () => boolean, timeout = 10_000) => {
  const started = Date.now()

  while (!check()) {
    if (Date.now() - started > timeout) {
      throw new Error('timed out waiting for the condition')
    }

    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)

    return true
  } catch {
    return false
  }
}

afterEach(async () => {
  setBackgroundStartWindowForTest()
  await stopAllBackground()
}, 20_000)

describe('localUrlOf', () => {
  it('reads the last local address even through ANSI colours', () => {
    const output = [
      '\u001b[32m➜\u001b[39m  Local:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m',
      '  Network: http://192.168.1.5:5173/',
      '  Local:   http://127.0.0.1:4173',
    ].join('\n')

    expect(localUrlOf(output)).toBe('http://localhost:4173')
  })

  it('keeps the scheme the server announced', () => {
    expect(localUrlOf('Listening on https://localhost:8443')).toBe('https://localhost:8443')
    expect(localUrlOf('ready at HTTP://0.0.0.0:3000')).toBe('http://localhost:3000')
  })

  it('returns undefined when the text names no local port', () => {
    expect(localUrlOf('ready in 300 ms')).toBeUndefined()
  })
})

describe('background registry', () => {
  it('starts a process, records its URL and output, and stops it', async () => {
    const sessionId = randomUUID()
    const events: string[] = []
    const stopListening = onBackgroundChanged((change) => {
      events.push(change.processes.map((process) => process.status).join(','))
    })

    const started = await startBackground({
      sessionId,
      cwd,
      command: `node -e "console.log('Local: http://localhost:5173/');setInterval(()=>{},1000)"`,
    })

    stopListening()

    expect(started.process.status).toBe('running')
    expect(started.process.pid).toBeGreaterThan(0)

    await waitFor(() => listBackground(sessionId)[0]?.url === 'http://localhost:5173')

    const listed = listBackground(sessionId)
    expect(listed).toHaveLength(1)
    expect(listed[0]?.sessionId).toBe(sessionId)
    expect(listed[0]?.command).toContain('localhost:5173')
    expect(outputBackground(listed[0]!.id, { lines: 20 }).output).toContain(
      'Local: http://localhost:5173/',
    )
    expect(backgroundReminderOf(sessionId)).toContain('bg-')
    expect(events.length).toBeGreaterThan(0)

    const stopped = await stopBackground(listed[0]!.id, sessionId)
    expect(stopped.status).toBe('stopped')
    expect(listBackground(sessionId)[0]?.status).toBe('stopped')
    expect(backgroundReminderOf(sessionId)).toBe('')
    expect(alive(started.process.pid!)).toBe(false)
  }, 20_000)

  it('stops a script together with the process it started', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pilot-bg-script-'))
    const pidFile = join(dir, 'pid.txt')
    const script = join(dir, 'serve.sh')

    writeFileSync(
      script,
      [
        '#!/usr/bin/env bash',
        `node -e 'require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); console.log("ready"); setInterval(() => {}, 1000)'`,
        '',
      ].join('\n'),
    )
    chmodSync(script, 0o755)

    try {
      const sessionId = randomUUID()
      const started = await startBackground({ sessionId, cwd: dir, command: './serve.sh' })

      await waitFor(() => {
        try {
          return Number(readFileSync(pidFile, 'utf8')) > 0
        } catch {
          return false
        }
      })

      const childPid = Number(readFileSync(pidFile, 'utf8'))
      const stopped = await stopBackground(started.process.id, sessionId)

      expect(stopped.status).toBe('stopped')
      expect(alive(childPid)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  }, 20_000)

  it('records a command that exits before the start grace ends', async () => {
    const sessionId = randomUUID()

    setBackgroundStartWindowForTest({ graceMs: 10_000, settleMs: 2_000 })

    const started = await startBackground({
      sessionId,
      cwd,
      command: `node -e "console.error('boom'); process.exit(3)"`,
    })

    expect(started.process.status).toBe('exited')
    expect(started.process.exitCode).toBe(3)
    expect(started.output).toContain('boom')
    expect(listBackground(sessionId)[0]?.status).toBe('exited')
    expect(outputBackground(started.process.id).output).toContain('boom')
  }, 20_000)

  it('rejects when the working directory does not exist', async () => {
    const sessionId = randomUUID()

    await expect(
      startBackground({
        sessionId,
        cwd: join(cwd, '__missing_workspace__'),
        command: 'echo hi',
      }),
    ).rejects.toThrow(/Could not start background process/)

    expect(listBackground(sessionId)).toEqual([])
  })

  it('keeps sessions apart and refuses to stop another session process', async () => {
    const first = randomUUID()
    const second = randomUUID()
    const running = await startBackground({
      sessionId: first,
      cwd,
      command: `node -e "setInterval(()=>{},1000)"`,
    })

    expect(listBackground(second)).toEqual([])
    await expect(stopBackground(running.process.id, second)).rejects.toThrow(
      /Unknown background process/,
    )
    await stopBackground(running.process.id, first)
  }, 20_000)
})
