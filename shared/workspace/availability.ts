import type { WorkspaceRoot } from './connections.js'
import { existsSync } from 'node:fs'
import { isLocalConnectionId } from './connections.js'

/**
 * Whether a container still has a folder to work in. Local roots answer from the filesystem; remote
 * roots ask the main process for the connection's cached state, never a fresh probe on this path.
 */
type RemoteAvailability = (root: WorkspaceRoot) => boolean

let remoteAvailability: RemoteAvailability = () => true

export const setRemoteAvailabilityResolver = (resolver: RemoteAvailability) => {
  remoteAvailability = resolver
}

export const rootAvailable = (root: WorkspaceRoot): boolean =>
  isLocalConnectionId(root.connectionId) ? existsSync(root.path) : remoteAvailability(root)
