import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { rootAvailable, setRemoteAvailabilityResolver } from './availability.js'

const temp = mkdtempSync(join(tmpdir(), 'pilot-availability-'))

afterEach(() => {
  setRemoteAvailabilityResolver(() => true)
  rmSync(temp, { recursive: true, force: true })
})

describe('workspace availability', () => {
  it('checks local roots on disk and remote roots through the cached resolver', () => {
    expect(rootAvailable({ id: 'a', connectionId: 'local', path: temp, name: null })).toBe(true)
    expect(
      rootAvailable({
        id: 'b',
        connectionId: 'local',
        path: join(temp, 'missing'),
        name: null,
      }),
    ).toBe(false)

    setRemoteAvailabilityResolver(() => false)
    expect(
      rootAvailable({ id: 'c', connectionId: 'wsl-ubuntu', path: '/home/dev', name: null }),
    ).toBe(false)
  })
})
