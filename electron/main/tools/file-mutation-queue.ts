import type { WorkspaceLocation } from '../../../shared/workspace/connections.js'
import type { WorkspaceBackend } from '../workspace/types.js'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { AsyncLocalStorage } from 'node:async_hooks'
import { posix } from 'node:path'
import { isWindows } from '../../../shared/platform.js'
import { isLocalConnectionId } from '../../../shared/workspace/connections.js'
import { RemoteError } from '../workspace/protocol.js'
import { canonicalPath } from './paths.js'

const queues = new Map<string, Promise<void>>()
// Reentrancy guard so outer gate locking and inner tool locking never deadlock on the same key.
const heldKeys = new AsyncLocalStorage<Set<string>>()

const canonicalRemotePath = async (
  backend: WorkspaceBackend,
  location: WorkspaceLocation,
): Promise<string> => {
  const normalized = posix.normalize(location.path)
  const trailing: string[] = []
  let current = normalized

  for (;;) {
    try {
      const real = await backend.fs.realpath({ connectionId: location.connectionId, path: current })

      return trailing.length > 0 ? posix.join(real, ...trailing) : real
    } catch (error) {
      if (
        error instanceof RemoteError &&
        (error.code === 'not_found' || error.code === 'not_dir')
      ) {
        const parent = posix.dirname(current)

        if (parent === current) {
          return normalized
        }

        trailing.unshift(posix.basename(current))
        current = parent
        continue
      }

      return normalized
    }
  }
}

const mutationKey = async (
  location: WorkspaceLocation,
  backend: WorkspaceBackend | null | undefined,
): Promise<string> => {
  if (isLocalConnectionId(location.connectionId)) {
    const resolved = canonicalPath(location.path)
    const normalized = isWindows ? resolved.toLowerCase() : resolved

    return `${location.connectionId}\0${normalized}`
  }

  const normalized = backend
    ? await canonicalRemotePath(backend, location)
    : posix.normalize(location.path)

  return `${location.connectionId}\0${normalized}`
}

/**
 * Serializes in-process `edit` and `write` mutations targeting the same canonical file within a
 * connection. Does not lock across processes or against `bash`.
 */
export const withFileMutationQueue = async <T>(
  location: WorkspaceLocation,
  fn: () => Promise<T>,
  options?: { backend?: WorkspaceBackend | null },
): Promise<T> => {
  const key = await mutationKey(location, options?.backend)
  const active = heldKeys.getStore()

  if (active?.has(key)) {
    return fn()
  }

  // Claim the slot synchronously before awaiting so concurrent callers cannot interleave.
  const previous = queues.get(key) ?? Promise.resolve()
  let release = () => {}
  const done = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => done)

  queues.set(key, tail)
  await previous

  const nextHeld = new Set(active)
  nextHeld.add(key)

  try {
    return await heldKeys.run(nextHeld, fn)
  } finally {
    release()

    if (queues.get(key) === tail) {
      queues.delete(key)
    }
  }
}

export const withToolMutationQueue = (
  tool: AgentTool<any>,
  targetOf: (rawPath: string) => { location: WorkspaceLocation; backend?: WorkspaceBackend | null },
): AgentTool<any> => {
  const execute = tool.execute

  return {
    ...tool,
    execute: (toolCallId, params, signal, onUpdate) => {
      const rawPath = (params as { path?: unknown } | undefined)?.path

      if (typeof rawPath !== 'string' || !rawPath.trim()) {
        return execute(toolCallId, params, signal, onUpdate)
      }

      const target = targetOf(rawPath)

      return withFileMutationQueue(
        target.location,
        () => execute(toolCallId, params, signal, onUpdate),
        {
          backend: target.backend,
        },
      )
    },
  }
}
