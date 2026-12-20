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

        return connection.kind === 'ssh'
          ? t('chat.connection.reason.sshNotInstalled')
          : t('chat.connection.reason.notInstalled')
      case 'auth_failed':
        return connection.kind === 'codespace'
          ? t('chat.connection.reason.codespaceAuthFailed', { name })
          : t('chat.connection.reason.authFailed', { name })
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

    if (state.state === 'unknown' || state.state === 'connecting') {
      return t('chat.connection.reason.connecting', { name: connectionDisplayName(connection) })
    }

    return ''
  }

  const remoteWorkspaceTitle = (container: ChatContainer): string | undefined => {
    const connectionId = remoteConnectionIdOf(container.roots)

    if (!connectionId) {
      return undefined
    }

    const overview = connectionOverviewOf(connectionId)

    if (!overview) {
      return t('chat.workspaceMissing')
    }

    const connection = overview.connection
    const environment =
      connection.kind === 'wsl'
        ? t('chat.environment.wsl', { distro: connection.distro })
        : connection.kind === 'codespace'
          ? t('chat.environment.codespace', { name: connectionDisplayName(connection) })
          : t('chat.environment.ssh', { host: connectionDisplayName(connection) })
    const paths = container.roots.map((root) => root.path).join(', ')
    const base = `${environment} · ${paths}`
    const problem = connectionProblemText(connection, overview.state)

    return problem ? `${base} — ${problem}` : base
  }

  const remoteWorkspaceDetail = (container: ChatContainer): string | undefined => {
    const connectionId = remoteConnectionIdOf(container.roots)

    if (!connectionId) {
      return undefined
    }

    const overview = connectionOverviewOf(connectionId)

    if (!overview) {
      return t('chat.workspaceMissing')
    }

    const status = connectionStatusText(overview.connection, overview.state)

    if (status) {
      return status
    }

    const name = connectionDisplayName(overview.connection)
    const paths = container.roots.map((root) => shortPath(root.path, connectionId)).join(', ')

    return `${name} · ${paths}`
  }

  const containerConnectionUnavailable = (
    container: ChatContainer,
  ): { connectionId: ConnectionId; name: string; text: string } | null => {
    const connectionId = remoteConnectionIdOf(container.roots)

    if (!connectionId) {
      return null
    }

    const overview = connectionOverviewOf(connectionId)

    if (!overview || overview.state.state !== 'unavailable') {
      return null
    }

    const name = connectionDisplayName(overview.connection)
    const problem = connectionProblemText(overview.connection, overview.state)

    return {
      connectionId,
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
