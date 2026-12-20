import type { ProcessExitInfo, RemoteDirEntry, RemoteStat } from './protocol.js'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { HelperClient } from './helper-client.js'
import { RemoteError } from './protocol.js'
import { launchWslHelper } from './transports/wsl.js'

const enabled = process.env.PILOT_TEST_WSL === '1'
const distro = process.env.PILOT_TEST_WSL_DISTRO?.trim() || 'Ubuntu'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!enabled)('WSL helper integration', () => {
  let client: HelperClient
  let root = ''
  let subdir = ''

  const writeFile = async (path: string, content: Buffer, createMode = 0o644): Promise<number> => {
    const { writeId } = await client.request<{ writeId: string }>('fs.writeOpen', {
      path,
      createMode,
    })

    try {
      const chunkSize = 64 * 1024

      for (let offset = 0; offset < content.length; offset += chunkSize) {
        await client.request('fs.writeChunk', {
          writeId,
          data: content.subarray(offset, offset + chunkSize).toString('base64'),
        })
      }

      const result = await client.request<{ mode: number }>('fs.writeClose', { writeId })

      return result.mode
    } catch (error) {
      await client.request('fs.writeClose', { writeId }).catch(() => undefined)
      throw error
    }
  }

  const readFile = async (path: string): Promise<Buffer> => {
    const chunks: Buffer[] = []
    let offset = 0

    for (;;) {
      const result = await client.request<{ data: string; eof: boolean }>('fs.read', {
        path,
        offset,
        length: 64 * 1024,
      })
      const chunk = Buffer.from(result.data, 'base64')

      chunks.push(chunk)
      offset += chunk.length

      if (result.eof || chunk.length === 0) {
        break
      }
    }

    return Buffer.concat(chunks)
  }

  const run = async (
    command: string,
    cwd = root,
  ): Promise<{ stdout: string; stderr: string } & ProcessExitInfo> => {
    const proc = await client.startProcess({ cwd, mode: 'bash-login', command })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []

    proc.onOutput((stream, chunk) => {
      if (stream === 'stdout') {
        stdout.push(chunk)
      } else {
        stderr.push(chunk)
      }
    })

    const exit = await proc.wait()

    return {
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
      ...exit,
    }
  }

  beforeAll(async () => {
    const transport = await launchWslHelper({ distro })
    client = await HelperClient.connect(transport, { timeoutMs: 30_000 })
    root = `${client.info.home}/.cache/pilot-m0-${randomUUID()}`
    subdir = `${root}/测试 目录`
    await client.request('fs.mkdir', { path: subdir, recursive: true })
  }, 120_000)

  afterAll(async () => {
    if (client && root) {
      await client.request('fs.remove', { path: root, recursive: true }).catch(() => undefined)
    }

    client?.close()
  }, 60_000)

  it('writes and reads binary-safe content with 0644, then stats, lists and resolves it', async () => {
    const file = `${subdir}/hello.txt`
    const content = Buffer.concat([
      Buffer.from('第一行\nline2\n', 'utf8'),
      Buffer.from([0, 1, 2, 255]),
    ])

    expect((await writeFile(file, content)) & 0o777).toBe(0o644)
    expect(await readFile(file)).toEqual(content)

    const stat = await client.request<RemoteStat>('fs.stat', { path: file })

    expect(stat.type).toBe('file')
    expect(stat.size).toBe(content.length)
    expect(stat.mode & 0o777).toBe(0o644)

    const listed = await client.request<{ entries: RemoteDirEntry[] }>('fs.list', { path: subdir })

    expect(listed.entries.find((entry) => entry.name === 'hello.txt')?.type).toBe('file')

    const resolved = await client.request<{ path: string }>('fs.realpath', { path: subdir })

    expect(resolved.path).toContain('测试 目录')
  }, 30_000)

  it('preserves an executable mode across overwrites and reports chmod changes', async () => {
    const script = `${root}/run.sh`

    expect((await writeFile(script, Buffer.from('#!/bin/sh\necho hi\n'), 0o755)) & 0o777).toBe(
      0o755,
    )
    expect((await writeFile(script, Buffer.from('#!/bin/sh\necho again\n'), 0o644)) & 0o777).toBe(
      0o755,
    )

    const changed = await client.request<{ mode: number }>('fs.chmod', {
      path: script,
      mode: 0o600,
    })

    expect(changed.mode & 0o777).toBe(0o600)
    expect((await writeFile(script, Buffer.from('x'), 0o644)) & 0o777).toBe(0o600)
  }, 30_000)

  it('runs login-shell commands with the right cwd and reports output and exit codes', async () => {
    const result = await run(`pwd; printf '你好'; printf 'oops' >&2; exit 7`, subdir)

    expect(result.stdout).toContain('测试 目录')
    expect(result.stdout).toContain('你好')
    expect(result.stderr).toContain('oops')
    expect(result.exitCode).toBe(7)

    const argv = await client.startProcess({
      cwd: root,
      mode: 'argv',
      program: 'uname',
      args: ['-s'],
    })
    const output: string[] = []

    argv.onOutput((_stream, chunk) => output.push(chunk.toString('utf8')))

    expect(await argv.wait()).toEqual({ exitCode: 0, signal: null })
    expect(output.join('').trim()).toBe('Linux')
  }, 30_000)

  it('kills the whole process group when a long command is canceled', async () => {
    const proc = await client.startProcess({
      cwd: root,
      mode: 'bash-login',
      command: 'sleep 47.321 & sleep 47.321 & wait',
    })

    await sleep(300)

    const startedAt = Date.now()

    await proc.kill('TERM')
    const exit = await proc.wait()

    expect(Date.now() - startedAt).toBeLessThan(5000)
    expect(exit.exitCode === null || exit.exitCode !== 0).toBe(true)

    await sleep(200)
    const leftovers = await run(`pgrep -f 'sleep 47[.]321' || true`)

    expect(leftovers.stdout.trim()).toBe('')
  }, 30_000)

  it('classifies a missing distro as a connectivity error', async () => {
    const failure = await launchWslHelper({ distro: `pilot-missing-${randomUUID()}` }).catch(
      (cause) => cause,
    )

    expect(failure).toBeInstanceOf(RemoteError)
    expect(['distro_missing', 'distro_unavailable']).toContain(failure.code)
  }, 30_000)
})
