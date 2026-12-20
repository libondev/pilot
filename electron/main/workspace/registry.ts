import type {
  CodespaceConnection,
  Connection,
  ConnectionId,
  ConnectionOverview,
  ConnectionState,
  PathContext,
  WorkspaceRoot,
} from '../../../shared/workspace/connections.js'
import type { HelperTransport } from './transport.js'
import type { WorkspaceBackend } from './types.js'
import { homedir } from 'node:os'
import { setRemoteAvailabilityResolver } from '../../../shared/workspace/availability.js'
import {
  deleteStoredConnection,
  listStoredConnections,
  readStoredConnection,
  saveStoredConnection,
} from '../../../shared/workspace/connection-store.js'
import { isLocalConnectionId, localConnection } from '../../../shared/workspace/connections.js'
import { hostSkillRoots } from '../skill-roots.js'
import { localBackend } from './local.js'
import { closePortForwardsForConnection } from './port-forward.js'
import { RemoteError } from './protocol.js'
import { createRemoteBackend } from './remote.js'
import { launchCodespaceHelper } from './transports/codespace.js'
import { launchSshHelper } from './transports/ssh.js'
import { launchWslHelper } from './transports/wsl.js'

const backends = new Map<ConnectionId, WorkspaceBackend>()
const states = new Map<ConnectionId, ConnectionState>()
const listeners = new Set<() => void>()

const notify = () => {
  for (const listener of listeners) {
    listener()
  }
}

export const readWorkspaceConnection = (id: ConnectionId): Connection | undefined =>
  isLocalConnectionId(id) ? localConnection : readStoredConnection(id)

export const listWorkspaceConnections = (): Connection[] => {
  return [localConnection, ...listStoredConnections()]
}

const cachedStateOf = (id: ConnectionId): ConnectionState => {
  if (isLocalConnectionId(id)) {
    return localBackend.status()
  }

  const cached = states.get(id)

  if (cached) {
    return cached
  }

  if (!readWorkspaceConnection(id)) {
    return {
      state: 'unavailable',
      reason: 'missing',
      message: `Connection ${id} does not exist.`,
    }
  }

  return { state: 'unknown' }
}

export const workspaceConnectionState = (id: ConnectionId): ConnectionState => cachedStateOf(id)

export const listConnectionOverviews = (): ConnectionOverview[] =>
  listWorkspaceConnections().map((connection) => ({
    connection,
    state: cachedStateOf(connection.id),
  }))

export const setWorkspaceConnectionState = (id: ConnectionId, state: ConnectionState): void => {
  if (isLocalConnectionId(id)) {
    return
  }

  states.set(id, state)
  notify()
}

export const subscribeConnectionStates = (listener: () => void): (() => void) => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

type ConnectOptions = { signal?: AbortSignal }

const launcherOf = (
  connection: Exclude<Connection, { kind: 'local' }>,
): {
  lostReason: 'distro_unavailable' | 'unreachable'
  connect: (options: ConnectOptions) => Promise<HelperTransport>
} => {
  switch (connection.kind) {
    case 'wsl':
      return {
        lostReason: 'distro_unavailable',
        connect: (options) => launchWslHelper({ distro: connection.distro, ...options }),
      }
    case 'ssh':
      return {
        lostReason: 'unreachable',
        connect: (options) => launchSshHelper({ connection, ...options }),
      }
    case 'codespace':
      return {
        lostReason: 'unreachable',
        connect: (options) => launchCodespaceHelper({ connection, ...options }),
      }
  }
}

export const workspaceBackend = (id: ConnectionId): WorkspaceBackend => {
  if (isLocalConnectionId(id)) {
    return localBackend
  }

  const existing = backends.get(id)

  if (existing) {
    return existing
  }

  const connection = readWorkspaceConnection(id)

  if (!connection || connection.kind === 'local') {
    throw new RemoteError('not_found', `Connection ${id} does not exist.`)
  }

  const launcher = launcherOf(connection)
  let backend: WorkspaceBackend | undefined
  backend = createRemoteBackend({
    connectionId: id,
    connect: launcher.connect,
    lostReason: launcher.lostReason,
    onState: (state) => {
      if (backends.get(id) !== backend) {
        return
      }

      setWorkspaceConnectionState(id, state)
    },
  })

  backends.set(id, backend)

  return backend
}

export const ensureWorkspaceConnection = (
  id: ConnectionId,
  signal?: AbortSignal,
): Promise<ConnectionState> => workspaceBackend(id).ensure(signal)

export const pathContextOf = (id: ConnectionId): PathContext => {
  if (isLocalConnectionId(id)) {
    return { remote: false, home: homedir() }
  }

  const state = states.get(id)

  return { remote: true, home: state?.state === 'ready' ? state.home : null }
}

export const workspacePathOptions = () => ({ contextOf: pathContextOf, hostRoots: hostSkillRoots })

export const persistWorkspaceConnection = (
  connection: Exclude<Connection, { kind: 'local' }>,
): Connection => {
  const saved = saveStoredConnection(connection)

  if (!states.has(saved.id)) {
    states.set(saved.id, { state: 'unknown' })
  }

  notify()

  return saved
}

const disposeBackend = (id: ConnectionId) => {
  closePortForwardsForConnection(id)
  const backend = backends.get(id)

  if (backend) {
    backends.delete(id)
    void backend.dispose()
  }
}

/** Drops the live helper session and cached state, forcing the next call to reconnect. */
export const resetWorkspaceConnection = (id: ConnectionId, nextState?: ConnectionState): void => {
  if (isLocalConnectionId(id)) {
    return
  }

  disposeBackend(id)

  if (readWorkspaceConnection(id)) {
    states.set(id, nextState ?? { state: 'unknown' })
  } else {
    states.delete(id)
  }

  notify()
}

/** Closes the helper and tunnels but keeps stored configuration; the next operation reconnects. */
export const disconnectWorkspaceConnection = (id: ConnectionId): void => {
  if (isLocalConnectionId(id)) {
    return
  }

  resetWorkspaceConnection(id, { state: 'disconnected' })
}

/** Codespaces whose helper session or startup is live, for the quit confirmation. */
export const runningCodespaceConnections = (): CodespaceConnection[] =>
  listConnectionOverviews().flatMap((entry) => {
    if (entry.connection.kind !== 'codespace') {
      return []
    }

    return entry.state.state === 'ready' || entry.state.state === 'connecting'
      ? [entry.connection]
      : []
  })

export const removeWorkspaceConnection = (id: ConnectionId): void => {
  if (isLocalConnectionId(id)) {
    return
  }

  deleteStoredConnection(id)
  disposeBackend(id)
  states.delete(id)
  notify()
}

setRemoteAvailabilityResolver((root: WorkspaceRoot) => {
  const state = cachedStateOf(root.connectionId)

  return state.state !== 'unavailable'
})
