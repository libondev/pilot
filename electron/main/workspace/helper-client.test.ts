import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { HelperClient } from './helper-client.js'
import { remoteHelperVersion, RemoteError } from './protocol.js'
import { childTransport } from './transport.js'

const fixture = join(
  process.cwd(),
  'electron',
  'main',
  'workspace',
  '__fixtures__',
  'fake-helper.mjs',
)
const children: ChildProcess[] = []
const clients: HelperClient[] = []

const spawnFixture = (
  args: string[] = [],
  onSpawn?: (child: ChildProcess) => void,
): ChildProcess => {
  const child = spawn(process.execPath, [fixture, ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })

  children.push(child)
  onSpawn?.(child)

  return child
}

const connectFixture = async (args: string[] = []): Promise<HelperClient> => {
  const spawned = spawnFixture(args)
  const client = await HelperClient.connect(childTransport(spawned, 'test-helper'), {
    timeoutMs: 5000,
  })

  clients.push(client)

  return client
}

const rejected = async (promise: Promise<unknown>): Promise<RemoteError> => {
  try {
    await promise
  } catch (error) {
    return error as RemoteError
  }

  throw new Error('expected the request to fail')
}

afterEach(() => {
  for (const client of clients.splice(0)) {
    client.close()
  }

  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
  }
})

describe('HelperClient', () => {
  it('completes the handshake and round-trips requests', async () => {
    const client = await connectFixture()

    expect(client.info).toEqual({
      protocol: 1,
      helperVersion: remoteHelperVersion,
      os: 'linux',
      arch: 'amd64',
      home: '/home/tester',
      uid: 1000,
    })
    expect(await client.request('ping')).toEqual({ pong: true })
    expect(await client.request('echo', { nested: [1, '二'] })).toEqual({ nested: [1, '二'] })
  })

  it('surfaces helper error codes and messages', async () => {
    const client = await connectFixture()
    const error = await rejected(
      client.request('fail', { code: 'not_found', message: 'missing file' }),
    )

    expect(error).toBeInstanceOf(RemoteError)
    expect(error.code).toBe('not_found')
    expect(error.message).toBe('missing file')

    const unknown = await rejected(client.request('nope'))

    expect(unknown.code).toBe('unsupported')
  })

  it('rejects with timeout and aborted codes and keeps serving afterwards', async () => {
    const client = await connectFixture()
    const timedOut = await rejected(client.request('slow', { delay: 300 }, { timeoutMs: 20 }))

    expect(timedOut).toBeInstanceOf(RemoteError)
    expect(timedOut.code).toBe('timeout')

    const controller = new AbortController()
    const pending = rejected(client.request('slow', { delay: 300 }, { signal: controller.signal }))

    controller.abort()
    const aborted = await pending

    expect(aborted.code).toBe('aborted')
    expect(await client.request('ping')).toEqual({ pong: true })
  })

  it('streams process output and resolves the exit code', async () => {
    const client = await connectFixture()
    const proc = await client.startProcess({ cwd: '/tmp', mode: 'bash-login', command: 'both' })
    const output: { stream: string; text: string }[] = []

    proc.onOutput((stream, chunk) => {
      output.push({ stream, text: chunk.toString('utf8') })
    })

    const exit = await proc.wait()

    expect(exit).toEqual({ exitCode: 2, signal: null })
    expect(output).toEqual(
      expect.arrayContaining([
        { stream: 'stdout', text: 'out' },
        { stream: 'stderr', text: 'err' },
      ]),
    )
  })

  it('keeps output emitted before the handle is created', async () => {
    const client = await connectFixture()
    const proc = await client.startProcess({ cwd: '/tmp', mode: 'bash-login', command: 'instant' })
    const output: string[] = []

    proc.onOutput((_stream, chunk) => output.push(chunk.toString('utf8')))

    expect(await proc.wait()).toEqual({ exitCode: 0, signal: null })
    expect(output.join('')).toBe('instant\n')
  })

  it('caps output buffered before the process handle exists', async () => {
    const client = await connectFixture()
    const proc = await client.startProcess({
      cwd: '/tmp',
      mode: 'bash-login',
      command: 'spam-orphan',
    })
    let bytes = 0
    let chunks = 0

    proc.onOutput((_stream, chunk) => {
      bytes += chunk.length
      chunks += 1
    })

    expect(await proc.wait()).toEqual({ exitCode: 0, signal: null })
    expect(bytes).toBe(2 * 1024 * 1024)
    expect(chunks).toBe(8)
  })

  it('kills a running process and reports the termination signal', async () => {
    const client = await connectFixture()
    const proc = await client.startProcess({ cwd: '/tmp', mode: 'bash-login', command: 'sleep' })
    const seen: string[] = []

    proc.onOutput((_stream, chunk) => seen.push(chunk.toString('utf8')))

    await proc.kill('TERM')
    const exit = await proc.wait()

    expect(exit.signal).toBe('TERM')
    expect(seen.join('')).toContain('started')
  })

  it('rejects pending requests and process waits when the connection closes', async () => {
    const client = await connectFixture()
    const slow = rejected(client.request('slow', { delay: 300 }))
    const proc = await client.startProcess({ cwd: '/tmp', mode: 'bash-login', command: 'sleep' })
    const wait = rejected(proc.wait())

    client.close()

    expect((await slow).code).toBe('disconnected')
    expect((await wait).code).toBe('disconnected')
  })

  it('rejects a helper speaking another protocol version', async () => {
    let child: ChildProcess | undefined
    const spawned = spawnFixture(['--protocol', '2'], (value) => {
      child = value
    })
    const error = await rejected(
      HelperClient.connect(childTransport(spawned, 'test-helper'), { timeoutMs: 5000 }),
    )

    expect(child).toBeTruthy()
    expect(error).toBeInstanceOf(RemoteError)
    expect(error.code).toBe('protocol_mismatch')
  })
})
