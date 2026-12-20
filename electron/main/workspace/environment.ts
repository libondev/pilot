import type { ChatToolEnvironment } from '../../../shared/chat/chat.js'
import type { ConnectionId } from '../../../shared/workspace/connections.js'
import { isLocalConnectionId, localConnectionId } from '../../../shared/workspace/connections.js'
import { readWorkspaceConnection } from './registry.js'

const localPlatform = (): 'win32' | 'darwin' | 'linux' =>
  process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux'

/** Display-only environment a tool call or background process ran in. */
export const chatEnvironmentOf = (connectionId: ConnectionId, cwd: string): ChatToolEnvironment => {
  if (!isLocalConnectionId(connectionId)) {
    const connection = readWorkspaceConnection(connectionId)

    if (connection?.kind === 'wsl') {
      return { kind: 'wsl', distro: connection.distro, cwd }
    }

    if (connection?.kind === 'ssh') {
      return {
        kind: 'ssh',
        hostLabel: connection.name || `${connection.user}@${connection.host}`,
        cwd,
      }
    }

    if (connection?.kind === 'codespace') {
      return { kind: 'codespace', name: connection.name || connection.codespace, cwd }
    }
  }

  return { kind: 'local', platform: localPlatform(), cwd }
}

export const hostEnvironmentOf = (host: {
  roots: readonly { connectionId?: ConnectionId }[]
  cwd: string
}): ChatToolEnvironment =>
  chatEnvironmentOf(host.roots[0]?.connectionId ?? localConnectionId, host.cwd)
