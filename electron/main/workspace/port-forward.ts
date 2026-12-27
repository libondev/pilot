import type { Connection, ConnectionId } from '../../../shared/workspace/connections.js'
import type { ChildProcess } from 'node:child_process'
import { connect, createServer } from 'node:net'
import { messageOf } from '../../../shared/core/guards.js'
import { killProcessTree } from './process-tree.js'
import { RemoteError } from './protocol.js'
import { spawnCodespacePortForward } from './transports/codespace.js'
import { spawnSshPortForward } from './transports/ssh.js'

const defaultListenTimeoutMs = 20_000
const probeIntervalMs = 100
const stderrTailMax = 4096

export type PortForwardSpawner = (
  connection: Connection,
  localPort: number,
  remotePort: number,
  signal?: AbortSignal,
) => Promise<ChildProcess>

type PortForwardManager = {
  ensurePortForward: (
    connection: Connection,
    remotePort: number,
    signal?: AbortSignal,
  ) => Promise<number>
  forwardRemoteUrl: (
    connection: Connection,
    remoteUrl: string,
    signal?: AbortSignal,
  ) => Promise<string>
  closeForConnection: (connectionId: ConnectionId) => void
  activeConnectionIds: () => Set<ConnectionId>
  closeAll: () => void
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })

export const remotePortOfUrl = (remoteUrl: string): number | null => {
  try {
    const parsed = new URL(remoteUrl)
    const port = parsed.port
      ? Number(parsed.port)
      : parsed.protocol === 'https:'
        ? 443
        : parsed.protocol === 'http:'
          ? 80
          : NaN

    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
  } catch {
    return null
  }
}

export const forwardedUrlOf = (remoteUrl: string, localPort: number): string => {
  const parsed = new URL(remoteUrl)

  return `${parsed.protocol}//127.0.0.1:${localPort}`
}

const allocateLocalPort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer()

    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0

      server.close((error) => {
        if (error) {
          reject(error)
          return
        }

        resolve(port)
      })
    })
  })

const probePort = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    let settled = false

    const finish = (ok: boolean) => {
      if (settled) {
        return
      }

      settled = true
      socket.destroy()
      resolve(ok)
    }

    socket.setTimeout(500, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })

const waitForListening = async (
  port: number,
  child: ChildProcess,
  stderrOf: () => string,
  timeoutMs: number,
): Promise<void> => {
  let exit: { code: number | null; signal: NodeJS.Signals | null } | undefined
  let spawnError: Error | undefined
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    exit = { code, signal }
  }
  const onError = (error: Error) => {
    spawnError = error
  }

  child.once('exit', onExit)
  child.once('error', onError)

  try {
    const deadline = Date.now() + timeoutMs

    for (;;) {
      if (spawnError) {
        throw new RemoteError(
          (spawnError as NodeJS.ErrnoException).code === 'ENOENT' ? 'not_installed' : 'unreachable',
          spawnError.message,
        )
      }

      if (exit) {
        const detail = stderrOf().trim()
        const reason =
          detail ||
          `Port forwarding process exited with ${
            exit.signal ? `signal ${exit.signal}` : `code ${exit.code ?? 'unknown'}`
          }`

        throw new RemoteError('unreachable', reason)
      }

      if (await probePort(port)) {
        return
      }

      if (Date.now() >= deadline) {
        const detail = stderrOf().trim()

        throw new RemoteError(
          'unreachable',
          `Port forwarding timed out after ${timeoutMs}ms${detail ? `: ${detail}` : ''}`,
        )
      }

      await delay(probeIntervalMs)
    }
  } finally {
    child.off('exit', onExit)
    child.off('error', onError)
  }
}

export const createPortForwardManager = (
  spawnForward: PortForwardSpawner,
  options: {
    listenTimeoutMs?: number
    killChild?: (child: ChildProcess) => void
  } = {},
): PortForwardManager => {
  type Entry = {
    connectionId: ConnectionId
    remotePort: number
    localPort: number
    child: ChildProcess | null
    stderr: string
    exited: boolean
    disposed: boolean
    ready: Promise<number>
  }

  const forwards = new Map<string, Entry>()
  const timeoutMs = options.listenTimeoutMs ?? defaultListenTimeoutMs
  const killChild = options.killChild ?? ((child: ChildProcess) => killProcessTree(child, 'KILL'))
  const keyOf = (connectionId: ConnectionId, remotePort: number) => `${connectionId}\0${remotePort}`

  const dispose = (entry: Entry) => {
    if (entry.disposed) {
      return
    }

    entry.disposed = true

    if (entry.child && !entry.exited) {
      killChild(entry.child)
    }
  }

  const ensurePortForward = (
    connection: Connection,
    remotePort: number,
    signal?: AbortSignal,
  ): Promise<number> => {
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      return Promise.reject(new RemoteError('invalid', `Invalid remote port: ${remotePort}`))
    }

    const key = keyOf(connection.id, remotePort)
    const existing = forwards.get(key)

    if (existing) {
      return existing.ready
    }

    const entry: Entry = {
      connectionId: connection.id,
      remotePort,
      localPort: 0,
      child: null,
      stderr: '',
      exited: false,
      disposed: false,
      ready: Promise.resolve(0),
    }

    const ready = (async () => {
      if (signal?.aborted) {
        throw new RemoteError('aborted', 'Port forwarding aborted')
      }

      const localPort = await allocateLocalPort()

      entry.localPort = localPort

      let child: ChildProcess

      try {
        child = await spawnForward(connection, localPort, remotePort, signal)
      } catch (error) {
        if (error instanceof RemoteError) {
          throw error
        }

        throw new RemoteError('unreachable', messageOf(error))
      }

      if (entry.disposed) {
        killChild(child)
        throw new RemoteError('aborted', 'Port forwarding aborted')
      }

      entry.child = child
      child.stderr?.on('data', (chunk: Buffer) => {
        entry.stderr = (entry.stderr + chunk.toString('utf8')).slice(-stderrTailMax)
      })
      child.once('exit', () => {
        entry.exited = true

        if (forwards.get(key) === entry) {
          forwards.delete(key)
        }
      })

      await waitForListening(localPort, child, () => entry.stderr, timeoutMs)

      if (entry.disposed) {
        throw new RemoteError('aborted', 'Port forwarding aborted')
      }

      return localPort
    })()

    entry.ready = ready
    forwards.set(key, entry)

    void ready.catch(() => {
      if (forwards.get(key) === entry) {
        forwards.delete(key)
      }

      dispose(entry)
    })

    return ready
  }

  const forwardRemoteUrl = async (
    connection: Connection,
    remoteUrl: string,
    signal?: AbortSignal,
  ): Promise<string> => {
    const remotePort = remotePortOfUrl(remoteUrl)

    if (remotePort === null) {
      throw new RemoteError('invalid', `Unsupported URL for port forwarding: ${remoteUrl}`)
    }

    const localPort = await ensurePortForward(connection, remotePort, signal)

    return forwardedUrlOf(remoteUrl, localPort)
  }

  return {
    ensurePortForward,
    forwardRemoteUrl,
    closeForConnection: (connectionId) => {
      for (const [key, entry] of forwards) {
        if (entry.connectionId !== connectionId) {
          continue
        }

        forwards.delete(key)
        dispose(entry)
      }
    },
    activeConnectionIds: () => {
      const active = new Set<ConnectionId>()

      for (const entry of forwards.values()) {
        if (!entry.disposed && !entry.exited) {
          active.add(entry.connectionId)
        }
      }

      return active
    },
    closeAll: () => {
      for (const entry of forwards.values()) {
        dispose(entry)
      }

      forwards.clear()
    },
  }
}

const spawnConnectionForward: PortForwardSpawner = (connection, localPort, remotePort, signal) => {
  if (connection.kind === 'ssh') {
    return spawnSshPortForward(connection, localPort, remotePort, signal)
  }

  if (connection.kind === 'codespace') {
    return spawnCodespacePortForward(connection, localPort, remotePort, signal)
  }

  return Promise.reject(
    new RemoteError(
      'unsupported',
      `Port forwarding is not supported for ${connection.kind} connections.`,
    ),
  )
}

const defaultManager = createPortForwardManager(spawnConnectionForward)

export const forwardRemoteUrl = (
  connection: Connection,
  remoteUrl: string,
  signal?: AbortSignal,
): Promise<string> => defaultManager.forwardRemoteUrl(connection, remoteUrl, signal)

export const closePortForwardsForConnection = (connectionId: ConnectionId): void => {
  defaultManager.closeForConnection(connectionId)
}

export const portForwardConnectionIds = (): Set<ConnectionId> =>
  defaultManager.activeConnectionIds()

export const closeAllPortForwards = (): void => {
  defaultManager.closeAll()
}
