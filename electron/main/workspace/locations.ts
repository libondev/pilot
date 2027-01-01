import type { ConnectionId, WorkspaceLocation } from '../../../shared/workspace/connections.js'
import type { FsProbe } from './types.js'
import { basename, dirname, join, posix } from 'node:path'
import { listChatContainers } from '../../../shared/chat/chat-store.js'
import { canonicalPath } from '../../../shared/chat/workspace-file.js'
import { isLocalConnectionId, localConnectionId } from '../../../shared/workspace/connections.js'
import { RemoteError } from './protocol.js'
import { workspaceBackend } from './registry.js'

/** In-process notification that prompt inputs changed, so gate caches skip the next stat check. */
const promptInputListeners = new Set<(keys?: readonly string[]) => void>()

export const onPromptInputsInvalidated = (listener: (keys?: readonly string[]) => void) => {
  promptInputListeners.add(listener)
}

export const invalidatePromptInputs = (keys?: readonly string[]) => {
  for (const listener of promptInputListeners) {
    listener(keys)
  }
}

/** POSIX for remote connections, host-native for local ones. */
export const joinLocationPath = (connectionId: ConnectionId, base: string, ...parts: string[]) =>
  isLocalConnectionId(connectionId) ? join(base, ...parts) : posix.join(base, ...parts)

export const dirnameLocationPath = (connectionId: ConnectionId, path: string) =>
  isLocalConnectionId(connectionId) ? dirname(path) : posix.dirname(path)

export const basenameLocationPath = (connectionId: ConnectionId, path: string) =>
  isLocalConnectionId(connectionId) ? basename(path) : posix.basename(path)

export const normalizeConnectionPath = (connectionId: ConnectionId, path: string): string =>
  isLocalConnectionId(connectionId) ? canonicalPath(path) : posix.normalize(path)

export const normalizeLocationPath = (location: WorkspaceLocation): string =>
  normalizeConnectionPath(location.connectionId, location.path)

export const isMissingFsError = (error: unknown): boolean => {
  if (error instanceof RemoteError) {
    return ['not_found', 'not_dir', 'is_dir', 'permission', 'exists', 'not_empty'].includes(
      error.code,
    )
  }

  const code = (error as NodeJS.ErrnoException | undefined)?.code

  return (
    code === 'ENOENT' ||
    code === 'ENOTDIR' ||
    code === 'EISDIR' ||
    code === 'EACCES' ||
    code === 'EPERM'
  )
}

/** One backend call answers many paths on the same connection, in the order given. */
const probeLocationPaths = async (
  connectionId: ConnectionId,
  paths: readonly string[],
): Promise<FsProbe[]> => {
  if (!paths.length) {
    return []
  }

  const locations = paths.map((path): WorkspaceLocation => ({ connectionId, path }))
  const probed = await workspaceBackend(connectionId).fs.probe(locations)

  return locations.map((location, index) => {
    const entry = probed[index]

    return entry ? { ...entry, path: location.path } : { path: location.path, exists: false }
  })
}

export type GatePaths = Map<ConnectionId, Set<string>>

export const addGatePath = (
  byConnection: GatePaths,
  connectionId: ConnectionId,
  path: string,
): void => {
  let paths = byConnection.get(connectionId)

  if (!paths) {
    paths = new Set()
    byConnection.set(connectionId, paths)
  }

  paths.add(normalizeConnectionPath(connectionId, path))
}

/** A stable string of what a set of paths looks like, for comparing one turn's probe with the last. */
const probeGateSignature = async (
  byConnection: ReadonlyMap<ConnectionId, ReadonlySet<string>>,
): Promise<string> => {
  const items: string[] = []

  for (const [connectionId, paths] of byConnection) {
    const probed = await probeLocationPaths(connectionId, [...paths])

    for (const entry of probed) {
      items.push(
        [
          connectionId,
          entry.path,
          entry.exists ? '1' : '0',
          entry.type ?? '',
          entry.mtimeMs ?? 0,
          entry.size ?? 0,
        ].join('\0'),
      )
    }
  }

  return JSON.stringify(items.sort())
}

/** Memoizes async discovery results while their probed gate paths keep the same signature. */
export const createGateCache = <T>(
  options: { cap?: number; shouldInvalidate?: (keys?: readonly string[]) => boolean } = {},
) => {
  const cap = options.cap ?? 32
  const entries = new Map<string, { signature: string; gatePaths: GatePaths; value: T }>()
  const pending = new Map<string, Promise<T>>()
  let generation = 0

  const clear = () => {
    generation += 1
    entries.clear()
    pending.clear()
  }

  onPromptInputsInvalidated((keys) => {
    if (!options.shouldInvalidate || options.shouldInvalidate(keys)) {
      clear()
    }
  })

  const get = (
    key: string,
    load: () => Promise<{ value: T; gatePaths: GatePaths }>,
  ): Promise<T> => {
    const inFlight = pending.get(key)

    if (inFlight) {
      return inFlight
    }

    let task: Promise<T>

    task = (async () => {
      const gen = generation
      const cached = entries.get(key)

      if (cached) {
        const current = await probeGateSignature(cached.gatePaths)

        if (current === cached.signature && gen === generation) {
          return cached.value
        }
      }

      const loaded = await load()
      const signature = await probeGateSignature(loaded.gatePaths)

      if (gen === generation) {
        if (entries.size >= cap) {
          entries.clear()
        }

        entries.set(key, { signature, gatePaths: loaded.gatePaths, value: loaded.value })
      }

      return loaded.value
    })().finally(() => {
      if (pending.get(key) === task) {
        pending.delete(key)
      }
    })

    pending.set(key, task)

    return task
  }

  return { get, clear }
}

/** Remote roots win over the local fallback; the most specific root owns the path. */
export const locationOfPathInContainers = (path: string): WorkspaceLocation => {
  let best: string | null = null
  let connectionId: ConnectionId = localConnectionId

  for (const container of listChatContainers()) {
    for (const root of container.roots) {
      if (isLocalConnectionId(root.connectionId)) {
        continue
      }

      const rest = posix.relative(root.path, path)

      if (rest !== '' && (rest === '..' || rest.startsWith('../') || posix.isAbsolute(rest))) {
        continue
      }

      if (best === null || root.path.length > best.length) {
        best = root.path
        connectionId = root.connectionId
      }
    }
  }

  return best
    ? { connectionId, path: posix.normalize(path) }
    : { connectionId: localConnectionId, path }
}

export const statLocation = async (location: WorkspaceLocation) => {
  try {
    return await workspaceBackend(location.connectionId).fs.stat(location)
  } catch (error) {
    if (isMissingFsError(error)) {
      return null
    }

    throw error
  }
}

export const readLocationText = async (
  location: WorkspaceLocation,
  options: { maxBytes?: number } = {},
): Promise<string | null> => {
  try {
    const request = options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }
    const content = await workspaceBackend(location.connectionId).fs.readFile(location, request)

    return content.toString('utf8')
  } catch (error) {
    if (isMissingFsError(error)) {
      return null
    }

    throw error
  }
}
