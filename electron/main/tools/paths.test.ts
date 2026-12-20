import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { createPathResolver, isInside, isInsideConnection } from './paths.js'

describe('workspace path boundaries', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pilot-paths-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('expands tilde paths to homedir and rejects tilde escapes as outside workspace', () => {
    const resolvePath = createPathResolver([{ label: 'proj', path: root, connectionId: 'local' }])
    const resolved = resolvePath('~/.bashrc')

    expect(resolved.path).toBe(join(homedir(), '.bashrc'))
    expect(isInside(root, '~/.bashrc')).toBe(false)
    expect(isInside(root, resolved.path)).toBe(false)
  })

  it('treats filenames starting with double dots inside root as inside workspace', () => {
    const file = join(root, '..env')
    writeFileSync(file, 'A=1\n')

    expect(isInside(root, file)).toBe(true)
    expect(isInside(root, join(root, '..', 'outside.txt'))).toBe(false)
  })
})

describe('remote workspace paths', () => {
  const connectionOf = (connectionId: string) =>
    connectionId === 'wsl-ubuntu'
      ? { remote: true, home: '/home/dev' }
      : { remote: false, home: 'C:\\Users\\dev' }
  const roots = [
    { label: 'app', path: '/home/dev/app', connectionId: 'wsl-ubuntu' },
    { label: 'lib', path: '/home/dev/lib', connectionId: 'wsl-ubuntu' },
  ]

  it('resolves relative, labelled and absolute POSIX paths without host normalization', () => {
    const resolvePath = createPathResolver(roots, { contextOf: connectionOf })

    expect(resolvePath('src/main.ts')).toEqual({
      path: '/home/dev/app/src/main.ts',
      location: { connectionId: 'wsl-ubuntu', path: '/home/dev/app/src/main.ts' },
      note: '[app/src/main.ts]',
    })
    expect(resolvePath('lib/util.ts')).toEqual({
      path: '/home/dev/lib/util.ts',
      location: { connectionId: 'wsl-ubuntu', path: '/home/dev/lib/util.ts' },
      note: null,
    })
    expect(resolvePath('/etc/hosts')).toMatchObject({
      path: '/etc/hosts',
      location: { connectionId: 'wsl-ubuntu', path: '/etc/hosts' },
    })
    expect(resolvePath('/e/dir')).toMatchObject({ path: '/e/dir' })
  })

  it('expands ~ against the remote home and refuses an unknown home', () => {
    const resolvePath = createPathResolver(roots, { contextOf: connectionOf })
    const unknownHome = createPathResolver(roots, {
      contextOf: () => ({ remote: true, home: null }),
    })

    expect(resolvePath('~/notes.md')).toMatchObject({ path: '/home/dev/notes.md' })
    expect(() => unknownHome('~/notes.md')).toThrow(/remote home directory/)
  })

  it('checks containment with POSIX rules for remote roots', () => {
    const options = { contextOf: connectionOf }

    expect(
      isInsideConnection('wsl-ubuntu', '/home/dev/app', '/home/dev/app/src/a.ts', options),
    ).toBe(true)
    expect(isInsideConnection('wsl-ubuntu', '/home/dev/app', '/home/dev/app2/a.ts', options)).toBe(
      false,
    )
  })
})
