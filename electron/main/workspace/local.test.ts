import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { chmod as fsChmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { localConnectionId } from '../../../shared/workspace/connections.js'
import { localBackend } from './local.js'
import { RemoteError } from './protocol.js'

const location = (path: string) => ({ connectionId: localConnectionId, path })

const rejected = async (promise: Promise<unknown>): Promise<RemoteError> => {
  try {
    await promise
  } catch (error) {
    if (error instanceof RemoteError) {
      return error
    }

    throw error
  }

  throw new Error('expected the call to fail')
}

const nodeScript = (source: string): [string, string[]] => [process.execPath, ['-e', source]]

describe('local workspace backend', () => {
  let root: string

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pilot-local-backend-')))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reads, writes, lists, renames and removes files through fs', async () => {
    const dir = join(root, 'nested')
    const file = join(dir, 'hello.txt')
    const content = Buffer.from('第一行\nline2\n')

    await localBackend.fs.mkdir(location(dir), { recursive: true })
    const wrote = await localBackend.fs.writeFile(location(file), content)

    if (process.platform !== 'win32') {
      expect(wrote.mode & 0o777).toBe(0o644)
    }
    expect(await localBackend.fs.exists(location(file))).toBe(true)
    expect(await localBackend.fs.exists(location(join(dir, 'missing.txt')))).toBe(false)
    expect(await localBackend.fs.readFile(location(file))).toEqual(content)
    expect(await localBackend.fs.readRange(location(file), 1, 4)).toEqual(content.subarray(1, 5))

    const stat = await localBackend.fs.stat(location(file))

    expect(stat).toMatchObject({ type: 'file', size: content.length })
    expect(await localBackend.fs.list(location(dir))).toEqual([{ name: 'hello.txt', type: 'file' }])
    expect(await localBackend.fs.realpath(location(dir))).toBe(dir)

    const moved = join(dir, 'moved.txt')

    await localBackend.fs.rename(location(file), location(moved))
    expect(await localBackend.fs.exists(location(file))).toBe(false)
    expect(await localBackend.fs.exists(location(moved))).toBe(true)

    await localBackend.fs.remove(location(dir), { recursive: true })
    expect(await localBackend.fs.exists(location(dir))).toBe(false)
  })

  it('probes many paths in one call and lists missing ones as absent', async () => {
    const file = join(root, 'probe.txt')
    const dir = join(root, 'probe-dir')
    const missing = join(root, 'missing.txt')

    writeFileSync(file, 'hello')
    mkdirSync(dir)

    const probed = await localBackend.fs.probe([location(file), location(dir), location(missing)])

    expect(probed.map((entry) => [entry.path, entry.exists, entry.type ?? null])).toEqual([
      [file, true, 'file'],
      [dir, true, 'dir'],
      [missing, false, null],
    ])
    expect(probed[0]?.size).toBe(5)
    expect(probed[0]?.mtimeMs).toBeGreaterThan(0)
  })

  it('reports missing paths as not_found and oversized reads as unsupported', async () => {
    const missing = await rejected(localBackend.fs.stat(location(join(root, 'missing'))))

    expect(missing.code).toBe('not_found')

    const file = join(root, 'big.txt')

    await localBackend.fs.writeFile(location(file), Buffer.from('0123456789'))

    const tooLarge = await rejected(localBackend.fs.readFile(location(file), { maxBytes: 4 }))

    expect(tooLarge.code).toBe('unsupported')
  })

  it.skipIf(process.platform === 'win32')(
    'preserves an existing executable mode across writes',
    async () => {
      const script = join(root, 'run.sh')

      expect(
        (
          await localBackend.fs.writeFile(location(script), Buffer.from('#!/bin/sh\n'), {
            createMode: 0o755,
          })
        ).mode & 0o777,
      ).toBe(0o755)
      expect(
        (
          await localBackend.fs.writeFile(location(script), Buffer.from('echo hi\n'), {
            createMode: 0o644,
          })
        ).mode & 0o777,
      ).toBe(0o755)

      await fsChmod(script, 0o600)

      expect((await localBackend.fs.stat(location(script))).mode & 0o777).toBe(0o600)
    },
  )

  it('runs argv processes, streams output and reports the exit code', async () => {
    const [program, args] = nodeScript(
      'process.stdout.write("out"); process.stderr.write("err"); process.exit(3)',
    )
    const proc = await localBackend.exec.spawn(localConnectionId, {
      cwd: root,
      mode: 'argv',
      program,
      args,
    })
    const output: { stream: string; text: string }[] = []

    proc.onOutput((stream, chunk) => output.push({ stream, text: chunk.toString('utf8') }))

    expect(await proc.wait()).toEqual({ exitCode: 3, signal: null })
    expect(output).toEqual(
      expect.arrayContaining([
        { stream: 'stdout', text: 'out' },
        { stream: 'stderr', text: 'err' },
      ]),
    )
  }, 20_000)

  it('runs login-shell commands and captures their output', async () => {
    const result = await localBackend.exec.capture(localConnectionId, {
      cwd: root,
      mode: 'bash-login',
      command: "printf 'ok\\n'",
    })

    expect(result.exitCode).toBe(0)
    expect(result.stdout.toString('utf8')).toContain('ok')
  }, 20_000)

  it('rejects capture on timeout, abort and output overflow, and kills the process', async () => {
    const [program, args] = nodeScript('setInterval(() => {}, 1000)')
    const timedOut = await rejected(
      localBackend.exec.capture(localConnectionId, {
        cwd: root,
        mode: 'argv',
        program,
        args,
        timeoutMs: 100,
      }),
    )

    expect(timedOut.code).toBe('timeout')

    const controller = new AbortController()
    const pending = rejected(
      localBackend.exec.capture(localConnectionId, {
        cwd: root,
        mode: 'argv',
        program,
        args,
        signal: controller.signal,
      }),
    )

    controller.abort()
    expect((await pending).code).toBe('aborted')

    const [talker, talkerArgs] = nodeScript('process.stdout.write("x".repeat(1000))')
    const overflow = await rejected(
      localBackend.exec.capture(localConnectionId, {
        cwd: root,
        mode: 'argv',
        program: talker,
        args: talkerArgs,
        maxBuffer: 10,
      }),
    )

    expect(overflow.code).toBe('io')
    expect(
      await rejected(
        localBackend.exec.capture(localConnectionId, {
          cwd: root,
          mode: 'argv',
          program: join(root, 'missing-program'),
        }),
      ),
    ).toMatchObject({ code: 'not_found' })
  }, 20_000)

  it('kills a running process across process groups', async () => {
    const [program, args] = nodeScript('console.log("ready"); setInterval(() => {}, 1000)')
    const proc = await localBackend.exec.spawn(localConnectionId, {
      cwd: root,
      mode: 'argv',
      program,
      args,
    })
    let output = ''

    proc.onOutput((_stream, chunk) => {
      output += chunk.toString('utf8')
    })

    await new Promise((resolve) => setTimeout(resolve, 150))
    await proc.kill('KILL')
    const exit = await proc.wait()

    expect(output).toContain('ready')
    expect(exit.exitCode === null ? exit.signal : exit.exitCode).toBeTruthy()
  }, 20_000)
})
