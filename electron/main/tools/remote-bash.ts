import type { ProcessHandle } from '../workspace/types.js'
import type { RemoteToolContext } from './remote-file-tools.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { BashOperations } from '@earendil-works/pi-coding-agent'
import { createBashTool } from '@earendil-works/pi-coding-agent'
import { RemoteError } from '../workspace/protocol.js'

const maxTimeoutMs = 2_147_483_647
const maxTimeoutSeconds = maxTimeoutMs / 1000

const signalNumbers: Record<string, number> = {
  HUP: 1,
  INT: 2,
  QUIT: 3,
  KILL: 9,
  TERM: 15,
  PIPE: 13,
}

const timeoutMsOf = (timeout: number | undefined): number | undefined => {
  if (timeout === undefined) {
    return undefined
  }

  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error('Invalid timeout: must be a finite number of seconds')
  }

  const timeoutMs = timeout * 1000

  if (timeoutMs > maxTimeoutMs) {
    throw new Error(`Invalid timeout: maximum is ${maxTimeoutSeconds} seconds`)
  }

  return timeoutMs
}

const cleanEnv = (env: NodeJS.ProcessEnv | undefined): Record<string, string> => {
  const result: Record<string, string> = {}

  if (!env) {
    return result
  }

  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') {
      result[key] = value
    }
  }

  return result
}

export const createRemoteBashOperations = (
  context: Pick<RemoteToolContext, 'connectionId' | 'backend'>,
): BashOperations => ({
  exec: async (command, cwd, { onData, signal, timeout, env }) => {
    const timeoutMs = timeoutMsOf(timeout)

    if (signal?.aborted) {
      throw new Error('aborted')
    }

    const { backend, connectionId } = context

    try {
      const info = await backend.fs.stat({ connectionId, path: cwd })

      if (info.type !== 'dir') {
        throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`)
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Working directory does not exist')) {
        throw error
      }

      if (
        error instanceof RemoteError &&
        (error.code === 'not_found' || error.code === 'not_dir')
      ) {
        throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`)
      }

      throw error
    }

    let handle: ProcessHandle

    try {
      handle = await backend.exec.spawn(connectionId, {
        cwd,
        mode: 'bash-login',
        command,
        env: cleanEnv(env),
      })
    } catch (error) {
      if (error instanceof RemoteError && error.code === 'aborted') {
        throw new Error('aborted')
      }

      throw error
    }

    const unsubscribe = handle.onOutput((_stream, chunk) => onData(chunk))
    let timedOut = false
    let timeoutHandle: NodeJS.Timeout | undefined
    const onAbort = () => {
      void handle.kill('TERM').catch(() => undefined)
    }

    if (signal) {
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }

    if (timeoutMs !== undefined) {
      timeoutHandle = setTimeout(() => {
        timedOut = true
        void handle.kill('TERM').catch(() => undefined)
      }, timeoutMs)
      timeoutHandle.unref?.()
    }

    try {
      const exit = await handle.wait()

      if (signal?.aborted) {
        throw new Error('aborted')
      }

      if (timedOut) {
        throw new Error(`timeout:${timeout}`)
      }

      const exitCode = exit.exitCode ?? 128 + (exit.signal ? (signalNumbers[exit.signal] ?? 0) : 0)

      return { exitCode }
    } catch (error) {
      if (error instanceof RemoteError) {
        if (error.code === 'aborted' || signal?.aborted) {
          throw new Error('aborted')
        }

        if (timedOut) {
          throw new Error(`timeout:${timeout}`)
        }

        throw new Error(error.message)
      }

      throw error
    } finally {
      unsubscribe()

      if (timeoutHandle) {
        clearTimeout(timeoutHandle)
      }

      signal?.removeEventListener('abort', onAbort)
    }
  },
})

export const createRemoteBashTool = (
  context: Pick<RemoteToolContext, 'connectionId' | 'backend' | 'cwd'> & {
    env: () => Record<string, string>
  },
): AgentTool<any> => {
  const operations = createRemoteBashOperations(context)

  return createBashTool(context.cwd, {
    operations,
    spawnHook: (spawnContext) => ({
      ...spawnContext,
      env: { ...context.env() } as NodeJS.ProcessEnv,
    }),
  })
}
