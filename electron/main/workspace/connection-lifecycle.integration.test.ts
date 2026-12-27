import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../../../shared/storage/json-file.js'

const enabled = process.env.PILOT_TEST_WSL === '1'
const distro = process.env.PILOT_TEST_WSL_DISTRO?.trim() || 'Ubuntu'

describe.skipIf(!enabled)('connection lifecycle integration', () => {
  const connectionId = `wsl-lifecycle-${randomUUID()}`
  const dataHome = mkdtempSync(join(tmpdir(), 'pilot-lifecycle-'))
  let closeChatDatabase: () => void
  let removeWorkspaceConnection: (id: string) => void

  beforeAll(async () => {
    setDataDirForTest(dataHome)
    const { saveStoredConnection } = await import('../../../shared/workspace/connection-store.js')
    const db = await import('../../../shared/chat/chat-db.js')
    const registry = await import('./registry.js')

    closeChatDatabase = db.closeChatDatabase
    removeWorkspaceConnection = registry.removeWorkspaceConnection
    saveStoredConnection({ id: connectionId, kind: 'wsl', name: 'WSL lifecycle', distro })
  })

  afterAll(() => {
    removeWorkspaceConnection?.(connectionId)
    closeChatDatabase?.()
    setDataDirForTest(undefined)
    rmSync(dataHome, { recursive: true, force: true })
  })

  it('disconnects without deleting the workspace and reconnects on the next ensure', async () => {
    const registry = await import('./registry.js')

    const first = await registry.ensureWorkspaceConnection(connectionId)

    expect(first.state).toBe('ready')
    expect(registry.workspaceConnectionState(connectionId).state).toBe('ready')

    registry.resetWorkspaceConnection(connectionId, { state: 'disconnected' })

    expect(registry.workspaceConnectionState(connectionId).state).toBe('disconnected')
    expect(registry.readWorkspaceConnection(connectionId)).toMatchObject({ id: connectionId })

    const second = await registry.ensureWorkspaceConnection(connectionId)

    expect(second.state).toBe('ready')
    expect(registry.workspaceConnectionState(connectionId).state).toBe('ready')
  }, 120_000)
})
