import type {
  CodespaceConnection,
  Connection,
  ConnectionId,
  SshAuth,
  SshConnection,
  WslConnection,
} from './connections.js'
import { chatDatabase, transaction } from '../chat/chat-db.js'
import { isRecord } from '../core/guards.js'
import { isLocalConnectionId } from './connections.js'

/**
 * Non-local connections live in `sessions.db`; `local` is built in and never stored. Secrets stay in
 * the credential store, and an SSH connection only keeps the credential id it refers to.
 */

type ConnectionRow = {
  id: string
  kind: string
  name: string
  config: string
  created_at: string
  updated_at: string
}

const connectionColumns = 'id, kind, name, config, created_at, updated_at'

const parseJson = (value: string): unknown => {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

const parseAuth = (value: unknown): SshAuth | null => {
  if (!isRecord(value) || typeof value.kind !== 'string') {
    return null
  }

  if (value.kind === 'agent') {
    return { kind: 'agent' }
  }

  if (value.kind === 'key' && typeof value.keyPath === 'string' && value.keyPath.trim()) {
    return {
      kind: 'key',
      keyPath: value.keyPath.trim(),
      ...(typeof value.credentialId === 'string' && value.credentialId.trim()
        ? { credentialId: value.credentialId.trim() }
        : {}),
    }
  }

  if (
    value.kind === 'password' &&
    typeof value.credentialId === 'string' &&
    value.credentialId.trim()
  ) {
    return { kind: 'password', credentialId: value.credentialId.trim() }
  }

  return null
}

const parseConnection = (row: ConnectionRow): Connection | undefined => {
  const config = parseJson(row.config)

  if (!isRecord(config)) {
    return undefined
  }

  if (row.kind === 'wsl' && typeof config.distro === 'string' && config.distro.trim()) {
    return {
      id: row.id,
      kind: 'wsl',
      name: row.name,
      distro: config.distro.trim(),
    } satisfies WslConnection
  }

  if (row.kind === 'codespace' && typeof config.codespace === 'string' && config.codespace.trim()) {
    return {
      id: row.id,
      kind: 'codespace',
      name: row.name,
      codespace: config.codespace.trim(),
    } satisfies CodespaceConnection
  }

  if (
    row.kind === 'ssh' &&
    typeof config.host === 'string' &&
    config.host.trim() &&
    typeof config.user === 'string' &&
    config.user.trim()
  ) {
    const auth = parseAuth(config.auth)

    if (!auth) {
      return undefined
    }

    const port = typeof config.port === 'number' && Number.isInteger(config.port) ? config.port : 22

    return {
      id: row.id,
      kind: 'ssh',
      name: row.name,
      host: config.host.trim(),
      port,
      user: config.user.trim(),
      auth,
      ...(typeof config.proxyCommand === 'string' && config.proxyCommand.trim()
        ? { proxyCommand: config.proxyCommand.trim() }
        : { proxyCommand: null }),
    } satisfies SshConnection
  }

  return undefined
}

export const listStoredConnections = (): Connection[] =>
  (
    chatDatabase()
      .prepare(`select ${connectionColumns} from connections order by created_at, name`)
      .all() as ConnectionRow[]
  ).flatMap((row) => {
    const connection = parseConnection(row)

    return connection ? [connection] : []
  })

export const readStoredConnection = (id: ConnectionId): Connection | undefined => {
  if (!id || isLocalConnectionId(id)) {
    return undefined
  }

  const row = chatDatabase()
    .prepare(`select ${connectionColumns} from connections where id = ?`)
    .get(id) as ConnectionRow | undefined

  return row ? parseConnection(row) : undefined
}

const configOf = (connection: Connection): unknown => {
  if (connection.kind === 'wsl') {
    return { distro: connection.distro }
  }

  if (connection.kind === 'codespace') {
    return { codespace: connection.codespace }
  }

  if (connection.kind === 'ssh') {
    return {
      host: connection.host,
      port: connection.port,
      user: connection.user,
      auth: connection.auth,
      ...(connection.proxyCommand ? { proxyCommand: connection.proxyCommand } : {}),
    }
  }

  return null
}

export const saveStoredConnection = (
  connection: Exclude<Connection, { kind: 'local' }>,
): Connection => {
  if (isLocalConnectionId(connection.id)) {
    throw new Error('The local connection is built in and cannot be saved.')
  }

  const now = new Date().toISOString()
  const config = JSON.stringify(configOf(connection))

  transaction(() => {
    const db = chatDatabase()
    const existing = db.prepare('select id from connections where id = ?').get(connection.id)

    if (existing) {
      db.prepare(
        'update connections set kind = ?, name = ?, config = ?, updated_at = ? where id = ?',
      ).run(connection.kind, connection.name, config, now, connection.id)

      return
    }

    db.prepare(
      `insert into connections (id, kind, name, config, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?)`,
    ).run(connection.id, connection.kind, connection.name, config, now, now)
  })

  return connection
}

export const deleteStoredConnection = (id: ConnectionId): void => {
  if (isLocalConnectionId(id)) {
    return
  }

  chatDatabase().prepare('delete from connections where id = ?').run(id)
}
