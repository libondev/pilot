import { describe, expect, it } from 'vite-plus/test'
import {
  parseSettingsWorkspaces,
  settingsWorkspaceLocations,
  settingsWorkspaceRoots,
} from './workspaces.js'

describe('parseSettingsWorkspaces', () => {
  it('keeps each root connection and defaults an old entry to local', () => {
    const parsed = parseSettingsWorkspaces([
      {
        id: 'w1',
        name: 'remote',
        roots: ['/home/user/app'],
        locations: [{ connectionId: 'wsl:Ubuntu', path: '/home/user/app' }],
      },
      { id: 'w2', name: 'local', roots: ['E:\\work\\app'] },
    ])

    expect(parsed[0]?.locations).toEqual([{ connectionId: 'wsl:Ubuntu', path: '/home/user/app' }])
    expect(settingsWorkspaceLocations(parsed[1]!)).toEqual([
      { connectionId: 'local', path: 'E:\\work\\app' },
    ])
    expect(settingsWorkspaceRoots(parsed[0]!)[0]).toMatchObject({
      connectionId: 'wsl:Ubuntu',
      path: '/home/user/app',
    })
  })

  it('drops locations that no longer match a root', () => {
    const parsed = parseSettingsWorkspaces([
      {
        id: 'w1',
        name: 'remote',
        roots: ['/new'],
        locations: [{ connectionId: 'wsl:Ubuntu', path: '/old' }],
      },
    ])

    expect(parsed[0]?.locations).toBeUndefined()
  })
})
