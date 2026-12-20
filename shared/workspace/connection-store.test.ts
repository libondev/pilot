import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vite-plus/test'
import { setDataDirForTest } from '../storage/json-file.js'

const home = mkdtempSync(join(tmpdir(), 'pilot-connections-'))
setDataDirForTest(home)

const { chatDatabase, closeChatDatabase } = await import('../chat/chat-db.js')
const {
  deleteStoredConnection,
  listStoredConnections,
  readStoredConnection,
  saveStoredConnection,
} = await import('./connection-store.js')

afterAll(() => {
  closeChatDatabase()
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

describe('connection store', () => {
  it('round-trips a WSL connection and an SSH connection without secrets', () => {
    saveStoredConnection({ id: 'wsl-ubuntu', kind: 'wsl', name: 'Ubuntu', distro: 'Ubuntu' })
    saveStoredConnection({
      id: 'codespace:repo-abc',
      kind: 'codespace',
      name: 'repo',
      codespace: 'repo-abc',
    })
    saveStoredConnection({
      id: 'ssh-dev',
      kind: 'ssh',
      name: 'dev server',
      host: 'dev.example.com',
      port: 2222,
      user: 'deploy',
      auth: { kind: 'password', credentialId: 'ssh:ssh-dev:password' },
      proxyCommand: 'ssh -W %h:%p bastion',
    })

    const stored = listStoredConnections()

    expect(stored).toHaveLength(3)
    expect(stored).toEqual(
      expect.arrayContaining([
        { id: 'wsl-ubuntu', kind: 'wsl', name: 'Ubuntu', distro: 'Ubuntu' },
        { id: 'codespace:repo-abc', kind: 'codespace', name: 'repo', codespace: 'repo-abc' },
        {
          id: 'ssh-dev',
          kind: 'ssh',
          name: 'dev server',
          host: 'dev.example.com',
          port: 2222,
          user: 'deploy',
          auth: { kind: 'password', credentialId: 'ssh:ssh-dev:password' },
          proxyCommand: 'ssh -W %h:%p bastion',
        },
      ]),
    )
    expect(readStoredConnection('wsl-ubuntu')).toMatchObject({ distro: 'Ubuntu' })
    expect(readStoredConnection('local')).toBeUndefined()

    const raw = chatDatabase()
      .prepare('select config from connections where id = ?')
      .get('ssh-dev') as {
      config: string
    }

    expect(raw.config).toContain('credentialId')
    expect(JSON.parse(raw.config)).toMatchObject({
      auth: { kind: 'password', credentialId: 'ssh:ssh-dev:password' },
    })
  })

  it('updates an existing connection and deletes it', () => {
    saveStoredConnection({
      id: 'wsl-ubuntu',
      kind: 'wsl',
      name: 'Ubuntu 24.04',
      distro: 'Ubuntu-24.04',
    })

    expect(readStoredConnection('wsl-ubuntu')).toMatchObject({
      name: 'Ubuntu 24.04',
      distro: 'Ubuntu-24.04',
    })

    deleteStoredConnection('wsl-ubuntu')

    expect(readStoredConnection('wsl-ubuntu')).toBeUndefined()
    expect(listStoredConnections().map((connection) => connection.id)).not.toContain('wsl-ubuntu')
  })

  it('refuses to store the built-in local connection', () => {
    expect(() =>
      saveStoredConnection({
        id: 'local',
        kind: 'wsl',
        name: 'Not local',
        distro: 'Ubuntu',
      }),
    ).toThrow()
  })
})
