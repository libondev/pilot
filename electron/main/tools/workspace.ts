import type { ConnectionId } from '../../../shared/workspace/connections.js'
import type { WorkspaceBackend } from '../workspace/types.js'
import type { ToolHost } from './types.js'
import { localConnectionId } from '../../../shared/workspace/connections.js'
import { workspaceBackend } from '../workspace/registry.js'

export const connectionIdOfHost = (host: Pick<ToolHost, 'roots'>): ConnectionId =>
  host.roots[0]?.connectionId ?? localConnectionId

export const isRemoteHost = (host: Pick<ToolHost, 'roots'>): boolean =>
  connectionIdOfHost(host) !== localConnectionId

export const backendOfHost = (host: Pick<ToolHost, 'roots'>): WorkspaceBackend =>
  workspaceBackend(connectionIdOfHost(host))
