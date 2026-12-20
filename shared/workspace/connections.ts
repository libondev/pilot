/**
 * A workspace folder lives behind a connection. `local` is the machine Pilot runs on; `wsl` and
 * `ssh` name a remote Linux host whose paths are POSIX. Root ids are stable so checkpoints, caches
 * and IPC can name a folder without relying on its position or spelling.
 */

export const localConnectionId = 'local'

export type ConnectionKind = 'local' | 'wsl' | 'ssh'
export type ConnectionId = string

export type LocalConnection = {
  id: typeof localConnectionId
  kind: 'local'
  name: string
}

export type WslConnection = {
  id: ConnectionId
  kind: 'wsl'
  name: string
  distro: string
}

export type CodespaceConnection = {
  id: ConnectionId
  kind: 'codespace'
  name: string
  codespace: string
}

export type SshAuth =
  | { kind: 'agent' }
  | { kind: 'key'; keyPath: string; credentialId?: string }
  | { kind: 'password'; credentialId: string }

export type SshConnection = {
  id: ConnectionId
  kind: 'ssh'
  name: string
  host: string
  port: number
  user: string
  auth: SshAuth
  proxyCommand?: string | null
}

export type SshAuthInput =
  | { kind: 'agent' }
  | { kind: 'key'; keyPath: string; passphrase?: string }
  | { kind: 'password'; password?: string }

export type SaveSshConnectionRequest = {
  id?: ConnectionId
  name?: string
  host: string
  port: number
  user: string
  auth: SshAuthInput
  proxyCommand?: string | null
}

export type SshHostKey = {
  type: string
  fingerprint: string
  publicKey: string
}

export type SshHostKeyInfo = {
  host: string
  port: number
  keys: SshHostKey[]
}

export type Connection = LocalConnection | WslConnection | SshConnection | CodespaceConnection

export const localConnection: LocalConnection = {
  id: localConnectionId,
  kind: 'local',
  name: 'Local',
}

export const isLocalConnectionId = (id: string): id is typeof localConnectionId =>
  id === localConnectionId

export type WorkspaceLocation = {
  connectionId: ConnectionId
  path: string
}

/** A folder a container works in; `id` survives renames and adds. */
export type WorkspaceRoot = {
  id: string
  connectionId: ConnectionId
  path: string
  name: string | null
}

export type ConnectionUnavailableReason =
  | 'missing'
  | 'unsupported'
  | 'not_installed'
  | 'distro_missing'
  | 'distro_unavailable'
  | 'codespace_stopped'
  | 'codespace_missing'
  | 'auth_failed'
  | 'host_key'
  | 'unreachable'
  | 'helper_failed'
  | 'protocol_mismatch'
  | 'unsupported_platform'

export type ConnectionState =
  | { state: 'unknown' }
  | { state: 'connecting' }
  | { state: 'disconnected' }
  | {
      state: 'ready'
      home: string
      platform: 'linux' | 'darwin' | 'win32'
      arch: string
      helperVersion: string | null
    }
  | { state: 'unavailable'; reason: ConnectionUnavailableReason; message: string }

export type ConnectionOverview = {
  connection: Connection
  state: ConnectionState
}

export type WslDistroListing = { available: boolean; distros: string[] }

export type CodespaceSummary = {
  name: string
  displayName: string
  repository: string
  state: string
}

export type CodespaceListing = {
  status: 'ok' | 'not_installed' | 'auth_failed' | 'failed'
  codespaces: CodespaceSummary[]
}

export type CodespaceTarget = {
  codespace: string
  displayName?: string
}

/** Directories under a remote folder, as names only: the dialog only opens folders. */
export type RemoteDirectoryListing = {
  connectionId: ConnectionId
  path: string
  home: string
  entries: string[]
}

export type RemoteDirectoryResult =
  | { ok: true; listing: RemoteDirectoryListing }
  | { ok: false; reason: 'not_found' | 'not_dir' | 'permission' | 'unavailable' }

/** Request for adding a folder behind a connection as a new workspace. */
export type AddContainerByLocationRequest = { kind: 'folder' } & WorkspaceLocation

/** How a connection's paths are resolved: local host paths, or POSIX paths with a remote home. */
export type PathContext = {
  remote: boolean
  home: string | null
}

export const workspaceLocationOf = (
  root: Pick<WorkspaceRoot, 'connectionId' | 'path'>,
): WorkspaceLocation => ({ connectionId: root.connectionId, path: root.path })

export const sameWorkspaceLocation = (
  left: Pick<WorkspaceLocation, 'connectionId' | 'path'>,
  right: Pick<WorkspaceLocation, 'connectionId' | 'path'>,
): boolean => left.connectionId === right.connectionId && left.path === right.path
