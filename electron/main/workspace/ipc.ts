import type {
  CodespaceListing,
  Connection,
  ConnectionOverview,
  RemoteDirectoryResult,
  SaveSshConnectionRequest,
  SshAuth,
  SshConnection,
  WslDistroListing,
} from '../../../shared/workspace/connections.js'
import { ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { AppError } from '../../../shared/core/app-error.js'
import { isRecord } from '../../../shared/core/guards.js'
import { ipcChannels } from '../../../shared/ipc/channels.js'
import { isLocalConnectionId } from '../../../shared/workspace/connections.js'
import { broadcastToWindows } from '../broadcast.js'
import { credentialStore, withCredentialErrorAsync } from '../credentials.js'
import { pickPaths } from '../dialogs.js'
import { RemoteError } from './protocol.js'
import {
  ensureWorkspaceConnection,
  listConnectionOverviews,
  pathContextOf,
  persistWorkspaceConnection,
  readWorkspaceConnection,
  resetWorkspaceConnection,
  subscribeConnectionStates,
  workspaceBackend,
} from './registry.js'
import {
  codespaceWorkspaceFolder,
  listCodespaces,
  startCodespace,
  stopCodespace,
} from './transports/codespace.js'
import { fetchSshHostKeys, trustSshHostKeys } from './transports/ssh.js'
import { listWslDistros } from './transports/wsl.js'

let subscribed = false

const overviewOf = (id: string): ConnectionOverview => {
  const overview = listConnectionOverviews().find((entry) => entry.connection.id === id)

  if (!overview) {
    throw new AppError('chat.connectionMissing')
  }

  return overview
}

const wslConnectionId = (distro: string) => `wsl:${distro}`

const ensureWslConnection = async (distro: string): Promise<ConnectionOverview> => {
  const trimmed = distro.trim()

  if (!trimmed) {
    throw new AppError('chat.invalid', undefined, { detail: 'WSL distro name' })
  }

  const id = wslConnectionId(trimmed)
  const existing = readWorkspaceConnection(id)

  if (existing && (existing.kind !== 'wsl' || existing.distro !== trimmed)) {
    throw new AppError('chat.invalid', undefined, { detail: 'WSL connection collision' })
  }

  if (!existing) {
    persistWorkspaceConnection({ id, kind: 'wsl', name: trimmed, distro: trimmed })
  }

  await ensureWorkspaceConnection(id)

  return overviewOf(id)
}

const codespaceConnectionId = (codespace: string) => `codespace:${codespace}`

const connectionOfKind = <K extends Connection['kind']>(id: string, kind: K) => {
  const connection = readWorkspaceConnection(id)

  if (!connection || connection.kind !== kind) {
    throw new AppError('chat.connectionMissing')
  }

  return connection as Extract<Connection, { kind: K }>
}

const ensureCodespaceConnection = async (value: unknown): Promise<ConnectionOverview> => {
  if (!isRecord(value) || typeof value.codespace !== 'string' || !value.codespace.trim()) {
    throw new AppError('chat.invalid', undefined, { detail: 'Codespace name' })
  }

  const codespace = value.codespace.trim()

  if (/[\s\0]/.test(codespace)) {
    throw new AppError('chat.invalid', undefined, { detail: 'Codespace name' })
  }

  const displayName =
    typeof value.displayName === 'string' && value.displayName.trim()
      ? value.displayName.trim().slice(0, 120)
      : codespace
  const id = codespaceConnectionId(codespace)
  const existing = readWorkspaceConnection(id)

  if (existing && (existing.kind !== 'codespace' || existing.codespace !== codespace)) {
    throw new AppError('chat.invalid', undefined, { detail: 'Codespace connection collision' })
  }

  if (!existing) {
    persistWorkspaceConnection({ id, kind: 'codespace', name: displayName, codespace })
  } else if (displayName !== existing.name && displayName !== codespace) {
    persistWorkspaceConnection({ ...existing, name: displayName })
  }

  await ensureWorkspaceConnection(id)

  return overviewOf(id)
}

const listDistros = async (): Promise<WslDistroListing> => {
  if (process.platform !== 'win32') {
    return { available: false, distros: [] }
  }

  try {
    return { available: true, distros: await listWslDistros() }
  } catch (error) {
    if (error instanceof RemoteError) {
      if (error.code === 'not_installed' || /not installed|未安装|没有安装/i.test(error.message)) {
        return { available: false, distros: [] }
      }
    }

    return { available: true, distros: [] }
  }
}

const expandRemotePath = (home: string, input: string): string => {
  const trimmed = input.trim()

  if (!trimmed) {
    return home
  }

  if (trimmed === '~') {
    return home
  }

  if (trimmed.startsWith('~/')) {
    return posix.join(home, trimmed.slice(2))
  }

  return trimmed.startsWith('/') ? posix.normalize(trimmed) : posix.resolve(home, trimmed)
}

const directoryResultOf = async (location: unknown): Promise<RemoteDirectoryResult> => {
  if (!isRecord(location)) {
    return { ok: false, reason: 'unavailable' }
  }

  const connectionId = typeof location.connectionId === 'string' ? location.connectionId : ''
  const rawPath = typeof location.path === 'string' ? location.path : ''
  const connection = readWorkspaceConnection(connectionId)

  if (!connection || isLocalConnectionId(connectionId)) {
    return { ok: false, reason: 'unavailable' }
  }

  let home = pathContextOf(connectionId).home

  if (!home) {
    const state = await ensureWorkspaceConnection(connectionId)

    if (state.state !== 'ready') {
      return { ok: false, reason: 'unavailable' }
    }

    home = state.home
  }

  const target = expandRemotePath(home, rawPath)
  const backend = workspaceBackend(connectionId)

  try {
    const info = await backend.fs.stat({ connectionId, path: target })

    if (info.type !== 'dir') {
      return { ok: false, reason: 'not_dir' }
    }

    const entries = await backend.fs.list({ connectionId, path: target })
    const names = entries
      .filter((entry) => entry.type === 'dir')
      .map((entry) => entry.name)
      .sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()))

    return {
      ok: true,
      listing: { connectionId, path: target, home, entries: names },
    }
  } catch (error) {
    if (error instanceof RemoteError) {
      if (error.code === 'not_found') {
        return { ok: false, reason: 'not_found' }
      }

      if (error.code === 'permission') {
        return { ok: false, reason: 'permission' }
      }

      if (error.code === 'not_dir') {
        return { ok: false, reason: 'not_dir' }
      }
    }

    return { ok: false, reason: 'unavailable' }
  }
}

function invalidSsh(detail: string): never {
  throw new AppError('chat.invalid', undefined, { detail })
}

const sshFieldText = (value: unknown, field: string, allowSpace = false): string => {
  const text = typeof value === 'string' ? value.trim() : ''

  if (!text || text.startsWith('-') || (!allowSpace && /[\s\0]/.test(text))) {
    invalidSsh(field)
  }

  return text
}

const credentialIdFor = (id: string, kind: 'password' | 'passphrase') => `ssh:${id}:${kind}`

const saveSshConnection = async (value: unknown): Promise<ConnectionOverview> => {
  if (!isRecord(value)) {
    invalidSsh('SSH connection')
  }

  const request = value as Partial<SaveSshConnectionRequest>
  const host = sshFieldText(request.host, 'SSH host')
  const user = sshFieldText(request.user, 'SSH user')
  const port =
    typeof request.port === 'number' && Number.isInteger(request.port) ? request.port : NaN

  if (port < 1 || port > 65535) {
    invalidSsh('SSH port')
  }

  const requestedId = typeof request.id === 'string' && request.id.trim() ? request.id.trim() : ''
  const existing = requestedId ? readWorkspaceConnection(requestedId) : undefined

  if (existing && existing.kind !== 'ssh') {
    invalidSsh('SSH connection id')
  }

  const existingSsh = existing as SshConnection | undefined
  const id = existingSsh
    ? existingSsh.id
    : requestedId.startsWith('ssh:')
      ? requestedId
      : `ssh:${randomUUID()}`
  const passwordId = credentialIdFor(id, 'password')
  const passphraseId = credentialIdFor(id, 'passphrase')
  const oldIds = new Set<string>(
    existingSsh
      ? existingSsh.auth.kind === 'agent'
        ? []
        : existingSsh.auth.credentialId
          ? [existingSsh.auth.credentialId]
          : []
      : [],
  )
  const nextIds = new Set<string>()
  const authDraft = isRecord(request.auth)
    ? (request.auth as {
        kind?: unknown
        keyPath?: unknown
        passphrase?: unknown
        password?: unknown
      })
    : null

  if (!authDraft || typeof authDraft.kind !== 'string') {
    invalidSsh('SSH authentication')
  }

  let auth: SshAuth

  if (authDraft.kind === 'agent') {
    auth = { kind: 'agent' }
  } else if (authDraft.kind === 'key') {
    const keyPath = sshFieldText(authDraft.keyPath, 'SSH key path', true)
    const passphrase =
      typeof authDraft.passphrase === 'string' && authDraft.passphrase.length > 0
        ? authDraft.passphrase
        : undefined

    if (passphrase !== undefined) {
      await withCredentialErrorAsync(() => credentialStore.set(passphraseId, passphrase))
      auth = { kind: 'key', keyPath, credentialId: passphraseId }
      nextIds.add(passphraseId)
    } else if (
      existingSsh?.auth.kind === 'key' &&
      existingSsh.auth.keyPath === keyPath &&
      existingSsh.auth.credentialId
    ) {
      auth = { kind: 'key', keyPath, credentialId: existingSsh.auth.credentialId }
      nextIds.add(existingSsh.auth.credentialId)
    } else {
      auth = { kind: 'key', keyPath }
    }
  } else if (authDraft.kind === 'password') {
    const password =
      typeof authDraft.password === 'string' && authDraft.password.trim().length > 0
        ? authDraft.password
        : undefined

    if (password !== undefined) {
      await withCredentialErrorAsync(() => credentialStore.set(passwordId, password))
      auth = { kind: 'password', credentialId: passwordId }
      nextIds.add(passwordId)
    } else if (existingSsh?.auth.kind === 'password') {
      auth = { kind: 'password', credentialId: existingSsh.auth.credentialId }
      nextIds.add(existingSsh.auth.credentialId)
    } else {
      invalidSsh('SSH password')
    }
  } else {
    invalidSsh('SSH authentication')
  }

  const proxyCommand =
    typeof request.proxyCommand === 'string' && request.proxyCommand.trim()
      ? request.proxyCommand.trim()
      : null
  const name =
    typeof request.name === 'string' && request.name.trim()
      ? request.name.trim().slice(0, 120)
      : `${user}@${host}`
  const connection: SshConnection = {
    id,
    kind: 'ssh',
    name,
    host,
    port,
    user,
    auth,
    proxyCommand,
  }

  for (const oldId of oldIds) {
    if (!nextIds.has(oldId)) {
      await credentialStore.delete(oldId).catch(() => undefined)
    }
  }

  persistWorkspaceConnection(connection)

  if (existingSsh) {
    resetWorkspaceConnection(id)
  }

  return overviewOf(id)
}

export const registerWorkspaceConnections = () => {
  ipcMain.handle(ipcChannels.connections.list, () => listConnectionOverviews())
  ipcMain.handle(ipcChannels.connections.distros, () => listDistros())
  ipcMain.handle(ipcChannels.connections.ensure, async (_event, value: unknown) => {
    if (typeof value !== 'string' || !value) {
      throw new AppError('chat.connectionMissing')
    }

    if (!readWorkspaceConnection(value)) {
      throw new AppError('chat.connectionMissing')
    }

    await ensureWorkspaceConnection(value)

    return overviewOf(value)
  })
  ipcMain.handle(ipcChannels.connections.ensureWsl, (_event, value: unknown) => {
    if (typeof value !== 'string') {
      throw new AppError('chat.invalid', undefined, { detail: 'WSL distro name' })
    }

    return ensureWslConnection(value)
  })
  ipcMain.handle(ipcChannels.connections.codespaces, async (): Promise<CodespaceListing> => {
    try {
      return await listCodespaces()
    } catch {
      return { status: 'failed', codespaces: [] }
    }
  })
  ipcMain.handle(ipcChannels.connections.ensureCodespace, (_event, value: unknown) =>
    ensureCodespaceConnection(value),
  )
  ipcMain.handle(ipcChannels.connections.codespaceFolder, (_event, value: unknown) => {
    if (typeof value !== 'string' || !value.trim() || /[\s\0]/.test(value)) {
      return Promise.resolve('')
    }

    return codespaceWorkspaceFolder(value.trim())
  })
  ipcMain.handle(ipcChannels.connections.startCodespace, async (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) {
      throw new AppError('chat.connectionMissing')
    }

    await startCodespace(connectionOfKind(id, 'codespace'))
    resetWorkspaceConnection(id)
  })
  ipcMain.handle(ipcChannels.connections.stopCodespace, async (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) {
      throw new AppError('chat.connectionMissing')
    }

    const connection = connectionOfKind(id, 'codespace')

    await stopCodespace(connection)
    resetWorkspaceConnection(id, {
      state: 'unavailable',
      reason: 'codespace_stopped',
      message: `Codespace ${connection.codespace} is stopped.`,
    })
  })
  ipcMain.handle(ipcChannels.connections.disconnect, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) {
      throw new AppError('chat.connectionMissing')
    }

    const connection = readWorkspaceConnection(id)

    if (!connection || isLocalConnectionId(id)) {
      throw new AppError('chat.connectionMissing')
    }

    resetWorkspaceConnection(id, { state: 'disconnected' })
  })
  ipcMain.handle(ipcChannels.connections.saveSsh, (_event, value: unknown) =>
    saveSshConnection(value),
  )
  ipcMain.handle(ipcChannels.connections.sshHostKey, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) {
      throw new AppError('chat.connectionMissing')
    }

    return fetchSshHostKeys(connectionOfKind(id, 'ssh'))
  })
  ipcMain.handle(ipcChannels.connections.trustSshHost, async (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) {
      throw new AppError('chat.connectionMissing')
    }

    await trustSshHostKeys(connectionOfKind(id, 'ssh'))
    resetWorkspaceConnection(id)
  })
  ipcMain.handle(ipcChannels.connections.pickKey, async () => {
    const [path] = await pickPaths({ properties: ['openFile'] })

    return path ?? ''
  })
  ipcMain.handle(ipcChannels.connections.listDirs, (_event, value: unknown) =>
    directoryResultOf(value),
  )

  if (!subscribed) {
    subscribed = true
    let broadcastTimer: NodeJS.Timeout | undefined

    subscribeConnectionStates(() => {
      if (broadcastTimer) {
        return
      }

      broadcastTimer = setTimeout(() => {
        broadcastTimer = undefined
        broadcastToWindows(ipcChannels.connections.changed, listConnectionOverviews())
      }, 0)
      broadcastTimer.unref?.()
    })
  }
}
