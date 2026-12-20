import type { WorkspaceLocation } from '../../../shared/workspace/connections.js'
import { isLocalConnectionId } from '../../../shared/workspace/connections.js'
import { locationOfPathInContainers } from './locations.js'
import { readWorkspaceConnection } from './registry.js'

/** A Windows-visible path for reveal/open calls: WSL paths map to their UNC share. */
export const revealPathOfLocation = (location: WorkspaceLocation): string | null => {
  if (isLocalConnectionId(location.connectionId)) {
    return location.path
  }

  const connection = readWorkspaceConnection(location.connectionId)

  if (connection?.kind === 'wsl') {
    return `\\\\wsl.localhost\\${connection.distro}${location.path.replaceAll('/', '\\')}`
  }

  return null
}

export const revealPathOf = (path: string): string | null =>
  revealPathOfLocation(locationOfPathInContainers(path))
