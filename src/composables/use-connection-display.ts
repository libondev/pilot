import type { ChatContainer, ChatToolEnvironment } from '../../shared/chat/chat.js'
import type {
  Connection,
  ConnectionId,
  ConnectionState,
  WorkspaceRoot,
} from '../../shared/workspace/connections.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { connectionOverviewOf } from './use-connections.js'

export const remoteConnectionIdOf = (
  roots: readonly Pick<WorkspaceRoot, 'connectionId'>[],
): ConnectionId | null =>
  roots.find((root) => !isLocalConnectionId(root.connectionId))?.connectionId ?? null

export const isRemoteContainer = (container: Pick<ChatContainer, 'roots'>): boolean =>
  remoteConnectionIdOf(container.roots) !== null

export const connectionDisplayName = (connection: Connection): string => {
  if (connection.kind === 'wsl') {
    return connection.distro
  }

  if (connection.kind === 'ssh') {
    return connection.name || `${connection.user}@${connection.host}`
  }

  if (connection.kind === 'codespace') {
    return connection.name || connection.codespace
  }

  return connection.name
}

/** Renderer text for connections, environments and remote workspace roots. */
export const useConnectionDisplay = () => {
  const { t } = useI18n()

  const environmentText = (environment: ChatToolEnvironment): string => {
    if (environment.kind === 'wsl') {
      return t('chat.environment.wsl', { distro: environment.distro })
    }

    if (environment.kind === 'ssh') {
      return t('chat.environment.ssh', { host: environment.hostLabel })
    }

    if (environment.kind === 'codespace') {
      return t('chat.environment.codespace', { name: environment.name })
    }

    if (environment.platform === 'win32') {
      return t('chat.environment.windows')
    }

    return environment.platform === 'darwin'
      ? t('chat.environment.macos')
      : t('chat.environment.linux')
  }

  const shortPath = (path: string, connectionId: ConnectionId): string => {
    if (isLocalConnectionId(connectionId)) {
      return path
    }

    const state = connectionOverviewOf(connectionId)?.state
    const home = state?.state === 'ready' ? state.home : ''

    if (home && (path === home || path.startsWith(`${home}/`))) {
      return `~${path.slice(home.length)}`
    }

    return path
  }

  const connectionProblemText = (connection: Connection, state: ConnectionState): string => {
    const name = connectionDisplayName(connection)

    if (state.state !== 'unavailable') {
      return ''
    }

    switch (state.reason) {
      case 'distro_unavailable':
        return t('chat.connection.reason.distroUnavailable', { name })
      case 'distro_missing':
        return t('chat.connection.reason.distroMissing', { name })
      case 'not_installed':
        if (connection.kind === 'codespace') {
          return t('chat.connection.reason.codespaceNotInstalled')
        }

        if (connection.kind === 'ssh') {
          return t('chat.connection.reason.sshNotInstalled')
        }

        return t('chat.connection.reason.notInstalled')
      case 'auth_failed':
        if (connection.kind === 'codespace') {
          return t('chat.connection.reason.codespaceAuthFailed', { name })
        }

        return t('chat.connection.reason.authFailed', { name })
      case 'codespace_stopped':
        return t('chat.connection.reason.codespaceStopped', { name })
      case 'codespace_missing':
        return t('chat.connection.reason.codespaceMissing', { name })
      case 'host_key':
        return t('chat.connection.reason.hostKey', { name })
      default:
        return t('chat.connection.reason.unreachable', { name })
    }
  }

  const connectionStatusText = (connection: Connection, state: ConnectionState): string => {
    if (state.state === 'unavailable') {
      return connectionProblemText(connection, state)
    }

    if (state.state === 'disconnected') {
      return t('chat.connection.reason.disconnected', { name: connectionDisplayName(connection) })
    }

    if (state.state === 'unknown' || state.state === 'connecting') {
      return t('chat.connection.reason.connecting', { name: connectionDisplayName(connection) })
    }

    return ''
  }

  const connectionEnvironmentText = (connection: Connection): string => {
    switch (connection.kind) {
      case 'wsl':
        return t('chat.environment.wsl', { distro: connection.distro })
      case 'codespace':
        return t('chat.environment.codespace', { name: connectionDisplayName(connection) })
      case 'ssh':
        return t('chat.environment.ssh', { host: connectionDisplayName(connection) })
      default:
        return connection.name
    }
  }

  const remoteStateOf = (container: ChatContainer) => {
    const connectionId = remoteConnectionIdOf(container.roots)

    if (!connectionId) {
      return null
    }

    const overview = connectionOverviewOf(connectionId)

    return overview
      ? { connectionId, connection: overview.connection, state: overview.state }
      : { connectionId, connection: null, state: null }
  }

  const remoteWorkspaceTitle = (container: ChatContainer): string | undefined => {
    const remote = remoteStateOf(container)

    if (!remote) {
      return undefined
    }

    if (!remote.connection) {
      return t('chat.workspaceMissing')
    }

    const environment = connectionEnvironmentText(remote.connection)
    const paths = container.roots.map((root) => root.path).join(', ')
    const base = `${environment} · ${paths}`
    const status =
      remote.state.state === 'disconnected'
        ? t('chat.connection.reason.disconnected', {
            name: connectionDisplayName(remote.connection),
          })
        : connectionProblemText(remote.connection, remote.state)

    return status ? `${base} — ${status}` : base
  }

  const remoteWorkspaceDetail = (container: ChatContainer): string | undefined => {
    const remote = remoteStateOf(container)

    if (!remote) {
      return undefined
    }

    if (!remote.connection) {
      return t('chat.workspaceMissing')
    }

    const status = connectionStatusText(remote.connection, remote.state)

    if (status) {
      return status
    }

    const name = connectionDisplayName(remote.connection)
    const paths = container.roots
      .map((root) => shortPath(root.path, remote.connectionId))
      .join(', ')

    return `${name} · ${paths}`
  }

  const containerConnectionUnavailable = (
    container: ChatContainer,
  ): { connectionId: ConnectionId; name: string; text: string } | null => {
    const remote = remoteStateOf(container)

    if (!remote || !remote.connection || remote.state.state !== 'unavailable') {
      return null
    }

    const name = connectionDisplayName(remote.connection)
    const problem = connectionProblemText(remote.connection, remote.state)

    return {
      connectionId: remote.connectionId,
      name,
      text: problem || t('chat.connection.cannotConnect', { name }),
    }
  }

  return {
    environmentText,
    shortPath,
    connectionProblemText,
    connectionStatusText,
    remoteWorkspaceTitle,
    remoteWorkspaceDetail,
    containerConnectionUnavailable,
    localConnectionId,
  }
}
