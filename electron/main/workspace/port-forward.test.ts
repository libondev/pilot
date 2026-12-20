import type { Connection } from '../../../shared/workspace/connections.js'
import type { PortForwardSpawner } from './port-forward.js'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createServer as createHttpServer, get, type Server as HttpServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { createPortForwardManager, forwardedUrlOf, remotePortOfUrl } from './port-forward.js'

const connection: Connection = {
  id: 'ssh:test',
  kind: 'ssh',
  name: 'test',
  host: 'example.com',
  port: 22,
  user: 'deploy',
  auth: { kind: 'agent' },
  proxyCommand: null,
}

type FakeChild = ChildProcess & { stop: () => void }

const fakeChild = (stop: () => void): FakeChild => {
  const child = new EventEmitter() as FakeChild

  ;(child as unknown as { stderr: EventEmitter }).stderr = new EventEmitter()
  child.stop = stop
  child.kill = () => {
    stop()
    return true
  }

  return child
}

const fetchText = (url: string): Promise<string> =>
  new Promise((resolve, reject) => {
    get(url, { agent: false }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        body += chunk
      })
      response.on('end', () => resolve(body))
    }).on('error', reject)
  })

const servers: HttpServer[] = []
let stopped = 0

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close()
    server.closeAllConnections?.()
  }
  stopped = 0
})

describe('port forward URL helpers', () => {
  it('extracts ports and maps them to loopback URLs', () => {
    expect(remotePortOfUrl('http://localhost:3000')).toBe(3000)
    expect(remotePortOfUrl('https://localhost')).toBe(443)
    expect(remotePortOfUrl('http://127.0.0.1')).toBe(80)
    expect(remotePortOfUrl('not a url')).toBeNull()
    expect(forwardedUrlOf('http://localhost:3000', 41234)).toBe('http://127.0.0.1:41234')
    expect(forwardedUrlOf('https://localhost:8443', 41234)).toBe('https://127.0.0.1:41234')
  })
})

describe('createPortForwardManager', () => {
  it('opens one loopback tunnel per remote port, reuses it and closes it with the connection', async () => {
    let spawns = 0
    const spawner: PortForwardSpawner = async (_connection, localPort) => {
      spawns += 1
      const server = createHttpServer((_request, response) => response.end('hello'))
      servers.push(server)
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(localPort, '127.0.0.1', () => resolve())
      })

      return fakeChild(() => {
        stopped += 1
        server.close()
        server.closeAllConnections?.()
      })
    }
    const manager = createPortForwardManager(spawner, {
      killChild: (child) => (child as FakeChild).stop(),
    })

    const first = await manager.forwardRemoteUrl(connection, 'http://localhost:3000')

    expect(first).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(await fetchText(first)).toBe('hello')
    expect(spawns).toBe(1)

    const reuse = await manager.forwardRemoteUrl(connection, 'http://localhost:3000')

    expect(reuse).toBe(first)
    expect(spawns).toBe(1)

    const second = await manager.forwardRemoteUrl(connection, 'http://localhost:3100')

    expect(second).not.toBe(first)
    expect(spawns).toBe(2)

    manager.closeForConnection(connection.id)
    expect(stopped).toBe(2)

    const reopened = await manager.forwardRemoteUrl(connection, 'http://localhost:3000')

    expect(spawns).toBe(3)
    expect(reopened).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    manager.closeAll()
    expect(stopped).toBe(3)
  })

  it('reports the forwarding process error and drops the failed entry', async () => {
    let attempts = 0
    const manager = createPortForwardManager(async () => {
      attempts += 1
      const child = fakeChild(() => undefined)

      setImmediate(() => {
        ;(child as unknown as { stderr: EventEmitter }).stderr.emit(
          'data',
          Buffer.from('Permission denied (publickey).'),
        )
        child.emit('exit', 255, null)
      })

      return child
    })

    await expect(manager.forwardRemoteUrl(connection, 'http://localhost:3000')).rejects.toThrow(
      /Permission denied/,
    )
    await expect(manager.forwardRemoteUrl(connection, 'http://localhost:3000')).rejects.toThrow(
      /Permission denied/,
    )
    expect(attempts).toBe(2)
  })

  it('times out and kills a tunnel that never starts listening', async () => {
    let kills = 0
    const manager = createPortForwardManager(
      async () =>
        fakeChild(() => {
          kills += 1
        }),
      { listenTimeoutMs: 150, killChild: (child) => (child as FakeChild).stop() },
    )

    await expect(manager.forwardRemoteUrl(connection, 'http://localhost:3000')).rejects.toThrow(
      /timed out/,
    )
    expect(kills).toBe(1)
  })

  it('rejects an unsupported URL', async () => {
    const manager = createPortForwardManager(async () => fakeChild(() => undefined))

    await expect(manager.forwardRemoteUrl(connection, 'not a url')).rejects.toThrow(
      /Unsupported URL/,
    )
  })
})
