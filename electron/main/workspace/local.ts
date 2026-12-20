import type { ConnectionState, WorkspaceLocation } from '../../../shared/workspace/connections.js'
import type { RpcErrorCode } from './protocol.js'
import type {
  CaptureRequest,
  CaptureResult,
  FsDirEntry,
  FsStat,
  ProcessExit,
  ProcessHandle,
  ProcessOutputListener,
  ProcessStart,
  WorkspaceBackend,
  WorkspaceExec,
  WorkspaceFs,
} from './types.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import {
  access,
  chmod as fsChmod,
  lstat,
  mkdir as fsMkdir,
  open,
  readdir,
  readFile as fsReadFile,
  realpath as fsRealpath,
  rename as fsRename,
  rm as fsRm,
  rmdir,
  stat as fsStat,
  unlink,
  writeFile as fsWriteFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import process from 'node:process'
import { messageOf } from '../../../shared/core/guards.js'
import { isLocalConnectionId, localConnectionId } from '../../../shared/workspace/connections.js'
import { bashSpawnOf } from '../tools/bash-windows.js'
import { RemoteError } from './protocol.js'

const defaultReadMaxBytes = 8 * 1024 * 1024
const defaultCaptureMaxBuffer = 16 * 1024 * 1024
const killGraceMs = 2000

const codeOfError = (error: unknown): RpcErrorCode => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code

  switch (code) {
    case 'ENOENT':
      return 'not_found'
    case 'EACCES':
    case 'EPERM':
      return 'permission'
    case 'EEXIST':
      return 'exists'
    case 'EISDIR':
      return 'is_dir'
    case 'ENOTDIR':
      return 'not_dir'
    case 'ENOTEMPTY':
      return 'not_empty'
    default:
      return 'io'
  }
}

const localError = (error: unknown): RemoteError => {
  if (error instanceof RemoteError) {
    return error
  }

  return new RemoteError(codeOfError(error), messageOf(error))
}

const wrap = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work()
  } catch (error) {
    throw localError(error)
  }
}

const localPath = (location: WorkspaceLocation): string => {
  if (!isLocalConnectionId(location.connectionId)) {
    throw new RemoteError(
      'io',
      `The local backend cannot access ${location.connectionId}:${location.path}`,
    )
  }

  return location.path
}

const kindOfMode = (mode: {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}) => {
  if (mode.isFile()) {
    return 'file' as const
  }

  if (mode.isDirectory()) {
    return 'dir' as const
  }

  if (mode.isSymbolicLink()) {
    return 'symlink' as const
  }

  return 'other' as const
}

const throwIfAborted = (signal: AbortSignal | undefined, label: string) => {
  if (signal?.aborted) {
    throw new RemoteError('aborted', `${label} aborted`)
  }
}

const mergedEnv = (overrides: Record<string, string> | undefined): NodeJS.ProcessEnv => ({
  ...process.env,
  ...overrides,
})

const localFs: WorkspaceFs = {
  stat: (location) =>
    wrap(async () => {
      const info = await fsStat(localPath(location))

      return {
        type: kindOfMode(info),
        size: info.size,
        mode: info.mode & 0o777,
        mtimeMs: info.mtimeMs,
      } satisfies FsStat
    }),

  exists: async (location) => {
    const path = localPath(location)

    try {
      await access(path, constants.F_OK)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false
      }

      throw localError(error)
    }
  },

  list: (location) =>
    wrap(async () => {
      const entries = await readdir(localPath(location), { withFileTypes: true })

      return entries.map(
        (entry) => ({ name: entry.name, type: kindOfMode(entry) }) satisfies FsDirEntry,
      )
    }),

  readFile: (location, options = {}) =>
    wrap(async () => {
      throwIfAborted(options.signal, 'read')
      const path = localPath(location)
      const maxBytes = options.maxBytes ?? defaultReadMaxBytes
      const info = await fsStat(path)

      if (info.size > maxBytes) {
        throw new RemoteError('unsupported', `File is larger than ${maxBytes} bytes: ${path}`)
      }

      const content = await fsReadFile(path)

      if (content.length > maxBytes) {
        throw new RemoteError('unsupported', `File is larger than ${maxBytes} bytes: ${path}`)
      }

      throwIfAborted(options.signal, 'read')

      return content
    }),

  readRange: (location, offset, length, signal) =>
    wrap(async () => {
      throwIfAborted(signal, 'read')
      const path = localPath(location)

      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 0) {
        throw new RemoteError('invalid', 'offset and length must be non-negative integers')
      }

      const handle = await open(path, 'r')

      try {
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)

        return buffer.subarray(0, bytesRead)
      } finally {
        await handle.close()
      }
    }),

  writeFile: (location, content, options = {}) =>
    wrap(async () => {
      throwIfAborted(options.signal, 'write')
      const path = localPath(location)
      const createMode = (options.createMode ?? 0o644) & 0o7777
      const preserveMode = options.preserveMode ?? true
      let existingMode: number | null = null

      try {
        existingMode = (await fsStat(path)).mode & 0o777
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error
        }
      }

      await fsWriteFile(path, content, { mode: createMode })

      if (existingMode !== null && !preserveMode) {
        await fsChmod(path, createMode)
      }

      const info = await fsStat(path)

      return { mode: info.mode & 0o777 }
    }),

  mkdir: (location, options = {}) =>
    wrap(async () => {
      await fsMkdir(localPath(location), { recursive: options.recursive ?? false, mode: 0o755 })
    }),

  remove: (location, options = {}) =>
    wrap(async () => {
      const path = localPath(location)

      if (options.recursive) {
        await fsRm(path, { recursive: true, force: false })
        return
      }

      const info = await lstat(path)

      if (info.isDirectory()) {
        await rmdir(path)
        return
      }

      await unlink(path)
    }),

  rename: async (from, to) => {
    await wrap(() => fsRename(localPath(from), localPath(to)))
  },

  chmod: (location, mode) =>
    wrap(async () => {
      await fsChmod(localPath(location), mode & 0o7777)
    }),

  realpath: (location) => wrap(() => fsRealpath(localPath(location))),
}

const platformOf = (): 'linux' | 'darwin' | 'win32' => {
  if (process.platform === 'win32') {
    return 'win32'
  }

  if (process.platform === 'darwin') {
    return 'darwin'
  }

  return 'linux'
}

const signalOf = (name: NodeJS.Signals | null): string | null => {
  if (!name) {
    return null
  }

  return name.replace(/^SIG/, '')
}

const killTree = (child: ChildProcess, signal: 'TERM' | 'KILL'): void => {
  const pid = child.pid

  if (!pid) {
    return
  }

  if (process.platform === 'win32') {
    const killer = spawn(
      `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\taskkill.exe`,
      ['/F', '/T', '/PID', String(pid)],
      { windowsHide: true, stdio: 'ignore' },
    )

    killer.once('error', () => child.kill())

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

const startLocalProcess = async (
  connectionId: string,
  request: ProcessStart,
): Promise<ProcessHandle> => {
  if (!isLocalConnectionId(connectionId)) {
    throw new RemoteError('io', `The local backend cannot run commands on ${connectionId}`)
  }

  if (request.signal?.aborted) {
    throw new RemoteError('aborted', 'process start aborted')
  }

  try {
    const info = await fsStat(request.cwd)

    if (!info.isDirectory()) {
      throw new RemoteError('not_dir', `Working directory is not a directory: ${request.cwd}`)
    }
  } catch (error) {
    throw localError(error)
  }

  let shell: string
  let args: string[]
  let env: NodeJS.ProcessEnv
  let stdinCommand: string | undefined

  if (request.mode === 'bash-login') {
    const invocation = bashSpawnOf(request.command ?? '', request.env ?? {})
    shell = invocation.shell
    args = invocation.args
    env = invocation.env
    stdinCommand = invocation.stdinCommand
  } else {
    if (!request.program) {
      throw new RemoteError('invalid', 'program is required for argv mode')
    }

    shell = request.program
    args = request.args ?? []
    env = mergedEnv(request.env)
  }

  let child: ChildProcess

  try {
    child = spawn(shell, args, {
      cwd: request.cwd,
      env,
      detached: process.platform !== 'win32',
      stdio: [stdinCommand !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  } catch (error) {
    throw localError(error)
  }

  if (stdinCommand !== undefined) {
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(stdinCommand)
  }

  const listeners = new Set<ProcessOutputListener>()
  const forward = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
    for (const listener of listeners) {
      listener(stream, chunk)
    }
  }

  child.stdout?.on('data', forward('stdout'))
  child.stderr?.on('data', forward('stderr'))

  let exited = false
  let escalation: NodeJS.Timeout | undefined

  const clearEscalation = () => {
    if (escalation) {
      clearTimeout(escalation)
      escalation = undefined
    }
  }

  const exitPromise = new Promise<ProcessExit>((resolve, reject) => {
    let settled = false

    child.once('error', (error) => {
      if (settled) {
        return
      }

      settled = true
      clearEscalation()
      request.signal?.removeEventListener('abort', onAbort)
      reject(localError(error))
    })

    child.once('close', (code, signal) => {
      if (settled) {
        return
      }

      settled = true
      exited = true
      clearEscalation()
      request.signal?.removeEventListener('abort', onAbort)
      resolve({ exitCode: code, signal: signalOf(signal) })
    })

    const onAbort = () => {
      killTree(child, 'TERM')
      scheduleEscalation()
    }

    request.signal?.addEventListener('abort', onAbort, { once: true })
  })

  // A caller that never awaits wait() must not see an unhandled rejection from a failed spawn.
  void exitPromise.catch(() => undefined)

  const scheduleEscalation = () => {
    if (exited || escalation) {
      return
    }

    escalation = setTimeout(() => {
      escalation = undefined

      if (!exited) {
        killTree(child, 'KILL')
      }
    }, killGraceMs)
    escalation.unref?.()
  }

  const handle: ProcessHandle = {
    pid: child.pid ?? null,
    onOutput: (listener) => {
      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
    wait: () => exitPromise,
    kill: async (signal = 'TERM') => {
      if (exited) {
        return
      }

      killTree(child, signal)

      if (signal === 'TERM') {
        scheduleEscalation()
      }
    },
  }

  return handle
}

const localExec: WorkspaceExec = {
  spawn: startLocalProcess,

  capture: (connectionId, request: CaptureRequest) =>
    new Promise<CaptureResult>((resolve, reject) => {
      let handle: ProcessHandle | undefined
      let pendingError: RemoteError | null = null
      let finished = false
      let timeout: NodeJS.Timeout | undefined
      let unsubscribe: (() => void) | undefined
      const maxBuffer = request.maxBuffer ?? defaultCaptureMaxBuffer
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let stdoutBytes = 0
      let stderrBytes = 0
      let outputExceeded = false

      const cleanup = () => {
        if (timeout) {
          clearTimeout(timeout)
          timeout = undefined
        }

        unsubscribe?.()
        unsubscribe = undefined
        request.signal?.removeEventListener('abort', onAbort)
      }

      const stopProcess = async (current: ProcessHandle): Promise<void> => {
        await current.kill('KILL').catch(() => undefined)
        await Promise.race([
          current.wait().then(
            () => undefined,
            () => undefined,
          ),
          new Promise<void>((done) => {
            const timer = setTimeout(done, killGraceMs)
            timer.unref?.()
          }),
        ])
      }

      const finishReject = (error: RemoteError) => {
        if (finished) {
          return
        }

        if (!handle) {
          // The process is still starting: hold the error until it exists so it can be stopped
          pendingError = error
          cleanup()
          return
        }

        finished = true
        cleanup()
        const current = handle

        void stopProcess(current).finally(() => reject(error))
      }

      const onAbort = () => {
        finishReject(
          new RemoteError('aborted', `${request.command ?? request.program ?? 'command'} aborted`),
        )
      }

      if (request.signal?.aborted) {
        reject(new RemoteError('aborted', 'command aborted'))
        return
      }

      request.signal?.addEventListener('abort', onAbort, { once: true })

      if (request.timeoutMs !== undefined) {
        timeout = setTimeout(() => {
          finishReject(new RemoteError('timeout', `Command timed out after ${request.timeoutMs}ms`))
        }, request.timeoutMs)
        timeout.unref?.()
      }

      void startLocalProcess(connectionId, request)
        .then((started) => {
          handle = started

          if (pendingError) {
            finished = true
            const error = pendingError

            void stopProcess(started).finally(() => reject(error))
            return
          }

          if (finished) {
            void stopProcess(started)
            return
          }

          unsubscribe = started.onOutput((stream, chunk) => {
            if (stream === 'stdout') {
              stdout.push(chunk)
              stdoutBytes += chunk.length
            } else {
              stderr.push(chunk)
              stderrBytes += chunk.length
            }

            if (!outputExceeded && stdoutBytes + stderrBytes > maxBuffer) {
              outputExceeded = true
              finishReject(new RemoteError('io', `Command output exceeded ${maxBuffer} bytes`))
            }
          })

          void started
            .wait()
            .then((exit) => {
              if (finished) {
                return
              }

              finished = true
              cleanup()
              resolve({
                stdout: Buffer.concat(stdout),
                stderr: Buffer.concat(stderr),
                ...exit,
              })
            })
            .catch((error) => {
              finishReject(localError(error))
            })
        })
        .catch((error) => {
          if (pendingError) {
            finished = true
            cleanup()
            reject(pendingError)
            return
          }

          finishReject(localError(error))
        })
    }),
}

const localState = (): ConnectionState => ({
  state: 'ready',
  home: homedir(),
  platform: platformOf(),
  arch: process.arch,
  helperVersion: null,
})

export const localBackend: WorkspaceBackend = {
  connectionId: localConnectionId,
  fs: localFs,
  exec: localExec,
  status: localState,
  ensure: async () => localState(),
  subscribe: () => () => undefined,
  dispose: async () => undefined,
}
