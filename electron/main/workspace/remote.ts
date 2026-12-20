import type {
  ConnectionId,
  ConnectionState,
  ConnectionUnavailableReason,
  WorkspaceLocation,
} from '../../../shared/workspace/connections.js'
import type { ProcessExitInfo, RpcErrorCode } from './protocol.js'
import type { HelperTransport } from './transport.js'
import type {
  CaptureRequest,
  CaptureResult,
  FsDirEntry,
  FsStat,
  ProcessExit,
  ProcessHandle,
  ProcessStart,
  WorkspaceBackend,
  WorkspaceExec,
  WorkspaceFs,
} from './types.js'
import { messageOf } from '../../../shared/core/guards.js'
import { captureProcess } from './capture.js'
import { HelperClient } from './helper-client.js'
import { RemoteError } from './protocol.js'

const defaultReadMaxBytes = 8 * 1024 * 1024
const readChunkBytes = 1024 * 1024
const connectTimeoutMs = 30_000

export type RemoteBackendOptions = {
  connectionId: ConnectionId
  /** Starts the helper process on the remote host (launch script, stdio pipes). */
  connect: (options: { signal?: AbortSignal }) => Promise<HelperTransport>
  /** Reason shown when an established helper connection drops. */
  lostReason?: ConnectionUnavailableReason
  onState?: (state: ConnectionState) => void
}

const reasonOf = (
  code: RpcErrorCode,
  lostReason?: ConnectionUnavailableReason,
): ConnectionUnavailableReason => {
  switch (code) {
    case 'unsupported':
    case 'not_installed':
    case 'distro_missing':
    case 'distro_unavailable':
    case 'codespace_stopped':
    case 'codespace_missing':
    case 'auth_failed':
    case 'host_key':
    case 'unreachable':
    case 'helper_failed':
    case 'protocol_mismatch':
    case 'unsupported_platform':
      return code
    case 'disconnected':
      return lostReason ?? 'helper_failed'
    case 'timeout':
      return 'unreachable'
    default:
      return 'helper_failed'
  }
}

const unavailableOf = (
  error: unknown,
  lostReason?: ConnectionUnavailableReason,
): ConnectionState => {
  const remote =
    error instanceof RemoteError ? error : new RemoteError('helper_failed', messageOf(error))

  return {
    state: 'unavailable',
    reason: reasonOf(remote.code, lostReason),
    message: remote.message,
  }
}

const throwIfAborted = (signal: AbortSignal | undefined, label: string) => {
  if (signal?.aborted) {
    throw new RemoteError('aborted', `${label} aborted`)
  }
}

export const createRemoteBackend = (options: RemoteBackendOptions): WorkspaceBackend => {
  const { connectionId } = options
  let state: ConnectionState = { state: 'unknown' }
  let client: HelperClient | null = null
  let connecting: Promise<HelperClient> | null = null
  let unsubscribeClient: (() => void) | null = null
  let disposed = false
  const listeners = new Set<(state: ConnectionState) => void>()

  const setState = (next: ConnectionState) => {
    state = next
    options.onState?.(next)

    for (const listener of listeners) {
      listener(next)
    }
  }

  const connectClient = async (signal?: AbortSignal): Promise<HelperClient> => {
    if (disposed) {
      throw new RemoteError('disconnected', 'This connection has been removed.')
    }

    if (client && !client.isClosed) {
      if (state.state !== 'ready') {
        setState({
          state: 'ready',
          home: client.info.home,
          platform: 'linux',
          arch: client.info.arch,
          helperVersion: client.info.helperVersion,
        })
      }

      return client
    }

    if (connecting) {
      return connecting
    }

    setState({ state: 'connecting' })

    const attempt = (async () => {
      const transport = await options.connect({ signal })
      const next = await HelperClient.connect(transport, { timeoutMs: connectTimeoutMs })

      if (disposed) {
        next.close()
        throw new RemoteError('disconnected', 'This connection has been removed.')
      }

      client = next
      unsubscribeClient = next.onClose((error) => {
        if (client !== next) {
          return
        }

        client = null
        unsubscribeClient?.()
        unsubscribeClient = null
        setState(unavailableOf(error, options.lostReason))
      })
      setState({
        state: 'ready',
        home: next.info.home,
        platform: 'linux',
        arch: next.info.arch,
        helperVersion: next.info.helperVersion,
      })

      return next
    })()

    connecting = attempt

    try {
      return await attempt
    } catch (error) {
      setState(unavailableOf(error, options.lostReason))
      throw error instanceof RemoteError
        ? error
        : new RemoteError('helper_failed', messageOf(error))
    } finally {
      if (connecting === attempt) {
        connecting = null
      }
    }
  }

  const pathOf = (location: WorkspaceLocation): string => {
    if (location.connectionId !== connectionId) {
      throw new RemoteError(
        'io',
        `Location ${location.connectionId}:${location.path} does not belong to connection ${connectionId}`,
      )
    }

    return location.path
  }

  const fs: WorkspaceFs = {
    stat: async (location) => {
      const path = pathOf(location)
      const ready = await connectClient()
      const result = await ready.request<FsStat>('fs.stat', { path })

      return { type: result.type, size: result.size, mode: result.mode, mtimeMs: result.mtimeMs }
    },

    exists: async (location) => {
      const path = pathOf(location)
      const ready = await connectClient()

      try {
        await ready.request('fs.stat', { path })
        return true
      } catch (error) {
        if (error instanceof RemoteError && error.code === 'not_found') {
          return false
        }

        throw error
      }
    },

    list: async (location) => {
      const path = pathOf(location)
      const ready = await connectClient()
      const result = await ready.request<{ entries: FsDirEntry[] }>('fs.list', { path })

      return Array.isArray(result.entries) ? result.entries : []
    },

    readFile: async (location, request = {}) => {
      const path = pathOf(location)
      const maxBytes = request.maxBytes ?? defaultReadMaxBytes
      throwIfAborted(request.signal, 'read')
      const ready = await connectClient(request.signal)
      const chunks: Buffer[] = []
      let offset = 0
      let total = 0

      for (;;) {
        throwIfAborted(request.signal, 'read')
        const result = await ready.request<{ data: string; eof: boolean }>(
          'fs.read',
          { path, offset, length: Math.min(readChunkBytes, maxBytes + 1) },
          { signal: request.signal, timeoutMs: 30_000 },
        )
        const chunk = Buffer.from(result.data ?? '', 'base64')

        if (chunk.length > 0) {
          chunks.push(chunk)
          total += chunk.length

          if (total > maxBytes) {
            throw new RemoteError('unsupported', `File is larger than ${maxBytes} bytes: ${path}`)
          }
        }

        offset += chunk.length

        if (result.eof || chunk.length === 0) {
          break
        }
      }

      return Buffer.concat(chunks)
    },

    readRange: async (location, offset, length, signal) => {
      const path = pathOf(location)

      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 0) {
        throw new RemoteError('invalid', 'offset and length must be non-negative integers')
      }

      throwIfAborted(signal, 'read')
      const ready = await connectClient(signal)
      const chunks: Buffer[] = []
      let position = offset
      let remaining = length

      while (remaining > 0) {
        throwIfAborted(signal, 'read')
        const result = await ready.request<{ data: string; eof: boolean }>(
          'fs.read',
          { path, offset: position, length: Math.min(remaining, readChunkBytes) },
          { signal, timeoutMs: 30_000 },
        )
        const chunk = Buffer.from(result.data ?? '', 'base64')

        chunks.push(chunk)
        position += chunk.length
        remaining -= chunk.length

        if (result.eof || chunk.length === 0) {
          break
        }
      }

      return Buffer.concat(chunks)
    },

    writeFile: async (location, content, request = {}) => {
      const path = pathOf(location)
      const createMode = (request.createMode ?? 0o644) & 0o7777
      throwIfAborted(request.signal, 'write')
      const ready = await connectClient(request.signal)
      const opened = await ready.request<{ writeId: string }>('fs.writeOpen', { path, createMode })
      let closed = false

      try {
        for (let offset = 0; offset < content.length; offset += readChunkBytes) {
          throwIfAborted(request.signal, 'write')
          await ready.request('fs.writeChunk', {
            writeId: opened.writeId,
            data: content.subarray(offset, offset + readChunkBytes).toString('base64'),
          })
        }

        throwIfAborted(request.signal, 'write')
        const result = await ready.request<{ mode: number }>('fs.writeClose', {
          writeId: opened.writeId,
        })
        closed = true
        let mode = result.mode ?? createMode

        if (request.preserveMode === false) {
          const changed = await ready.request<{ mode?: number }>('fs.chmod', {
            path,
            mode: createMode,
          })
          mode = changed.mode ?? createMode
        }

        return { mode }
      } catch (error) {
        if (!closed) {
          await ready.request('fs.writeClose', { writeId: opened.writeId }).catch(() => undefined)
        }

        throw error
      }
    },

    mkdir: async (location, request = {}) => {
      const path = pathOf(location)
      const ready = await connectClient()
      await ready.request('fs.mkdir', { path, recursive: request.recursive ?? false })
    },

    remove: async (location, request = {}) => {
      const path = pathOf(location)
      const ready = await connectClient()
      await ready.request('fs.remove', { path, recursive: request.recursive ?? false })
    },

    rename: async (from, to) => {
      const fromPath = pathOf(from)
      const toPath = pathOf(to)
      const ready = await connectClient()
      await ready.request('fs.rename', { from: fromPath, to: toPath })
    },

    chmod: async (location, mode) => {
      const path = pathOf(location)
      const ready = await connectClient()
      await ready.request('fs.chmod', { path, mode: mode & 0o7777 })
    },

    realpath: async (location) => {
      const path = pathOf(location)
      const ready = await connectClient()
      const result = await ready.request<{ path: string }>('fs.realpath', { path })

      return result.path
    },
  }

  const spawn = async (
    targetConnectionId: ConnectionId,
    request: ProcessStart,
  ): Promise<ProcessHandle> => {
    if (targetConnectionId !== connectionId) {
      throw new RemoteError(
        'io',
        `The ${connectionId} backend cannot run commands on ${targetConnectionId}`,
      )
    }

    throwIfAborted(request.signal, 'process start')
    const ready = await connectClient(request.signal)
    const started = await ready.startProcess(
      {
        cwd: request.cwd,
        mode: request.mode,
        ...(request.program !== undefined ? { program: request.program } : {}),
        ...(request.args !== undefined ? { args: request.args } : {}),
        ...(request.command !== undefined ? { command: request.command } : {}),
        ...(request.env !== undefined ? { env: request.env } : {}),
      },
      { signal: request.signal },
    )
    let cleanupAbort: (() => void) | undefined

    const wait = (): Promise<ProcessExit> => {
      const exit = started.wait() as Promise<ProcessExitInfo>

      return exit.then(
        (value) => {
          cleanupAbort?.()
          return value
        },
        (error) => {
          cleanupAbort?.()
          throw error
        },
      )
    }

    if (request.signal) {
      const onAbort = () => {
        void started.kill('TERM').catch(() => undefined)
      }

      if (request.signal.aborted) {
        onAbort()
      } else {
        request.signal.addEventListener('abort', onAbort, { once: true })
        cleanupAbort = () => request.signal?.removeEventListener('abort', onAbort)
      }
    }

    return {
      pid: started.pid,
      onOutput: (listener) => started.onOutput(listener),
      wait,
      kill: async (signal = 'TERM') => {
        await started.kill(signal)
      },
    }
  }

  const exec: WorkspaceExec = {
    spawn,
    capture: (targetConnectionId, request: CaptureRequest): Promise<CaptureResult> =>
      captureProcess(
        () => spawn(targetConnectionId, request),
        request,
        request.command ?? request.program ?? 'command',
      ),
  }

  return {
    connectionId,
    fs,
    exec,
    status: () => state,
    ensure: async (signal) => {
      try {
        await connectClient(signal)
        return state
      } catch {
        return state
      }
    },
    subscribe: (listener) => {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
    dispose: async () => {
      if (disposed) {
        return
      }

      disposed = true
      connecting = null
      unsubscribeClient?.()
      unsubscribeClient = null
      const current = client
      client = null

      if (current) {
        const unsubscribe = current.onClose(() => undefined)
        current.close()
        unsubscribe()
      }

      setState({ state: 'unavailable', reason: 'missing', message: 'Connection has been removed.' })
    },
  }
}
