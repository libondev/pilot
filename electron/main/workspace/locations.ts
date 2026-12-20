import type { ConnectionId, WorkspaceLocation } from '../../../shared/workspace/connections.js'
import { dirname, join, posix } from 'node:path'
import { listChatContainers } from '../../../shared/chat/chat-store.js'
import { canonicalPath } from '../../../shared/chat/workspace-file.js'
import { isLocalConnectionId, localConnectionId } from '../../../shared/workspace/connections.js'
import { RemoteError } from './protocol.js'
import { workspaceBackend } from './registry.js'

/** POSIX for remote connections, host-native for local ones. */
export const joinLocationPath = (connectionId: ConnectionId, base: string, ...parts: string[]) =>
  isLocalConnectionId(connectionId) ? join(base, ...parts) : posix.join(base, ...parts)

export const dirnameLocationPath = (connectionId: ConnectionId, path: string) =>
  isLocalConnectionId(connectionId) ? dirname(path) : posix.dirname(path)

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

export const readPathText = (path: string, options: { maxBytes?: number } = {}) =>
  readLocationText(locationOfPathInContainers(path), options)
