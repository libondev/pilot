import type { WorkspaceRoot } from './connections.js'
import { existsSync } from 'node:fs'
import { isLocalConnectionId } from './connections.js'

/**
 * Whether a container still has a folder to work in. Local roots answer from the filesystem; remote
 * roots ask the main process for the connection's cached state, never a fresh probe on this path.
 */
type AvailabilityResolver = (root: WorkspaceRoot) => boolean

let localAvailability: AvailabilityResolver | null = null
let remoteAvailability: AvailabilityResolver = () => true

export const setLocalAvailabilityResolver = (resolver: AvailabilityResolver | null) => {
  localAvailability = resolver
}

export const setRemoteAvailabilityResolver = (resolver: AvailabilityResolver) => {
  remoteAvailability = resolver
}

export const rootAvailable = (root: WorkspaceRoot): boolean => {
  if (isLocalConnectionId(root.connectionId)) {
    return localAvailability ? localAvailability(root) : existsSync(root.path)
  }

  return remoteAvailability(root)
}
