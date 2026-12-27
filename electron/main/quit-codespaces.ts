import type { CodespaceConnection, ConnectionId } from '../../shared/workspace/connections.js'
import { listChatContainers, readChatSessionMeta } from '../../shared/chat/chat-store.js'
import { runningBackgroundConnections } from './background/registry.js'
import { busySessionIds } from './chat-runtime.js'
import { portForwardConnectionIds } from './workspace/port-forward.js'
import { runningCodespaceConnections } from './workspace/registry.js'

/** Connections carrying a live run, a running background process, or an active port forward. */
export const activeWorkspaceConnections = (): Set<ConnectionId> => {
  const containers = new Map(listChatContainers().map((entry) => [entry.id, entry]))
  const active = new Set<ConnectionId>(runningBackgroundConnections())

  for (const id of portForwardConnectionIds()) {
    active.add(id)
  }

  for (const sessionId of busySessionIds()) {
    const containerId = readChatSessionMeta(sessionId)?.containerId
    const container = containerId ? containers.get(containerId) : undefined

    for (const root of container?.roots ?? []) {
      active.add(root.connectionId)
    }
  }

  return active
}

export const pickActiveCodespaces = (
  live: readonly CodespaceConnection[],
  active: ReadonlySet<ConnectionId>,
): CodespaceConnection[] => live.filter((connection) => active.has(connection.id))

/** Codespaces that are connected and still have work running on them, for the quit confirmation. */
export const codespacesWithActiveWork = (): CodespaceConnection[] =>
  pickActiveCodespaces(runningCodespaceConnections(), activeWorkspaceConnections())
