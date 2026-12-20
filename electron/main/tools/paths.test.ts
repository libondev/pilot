import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { isWindows } from '../../../shared/platform.js'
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

  it('refuses a Windows path that is not inside a registered host folder', () => {
    const resolvePath = createPathResolver(roots, { contextOf: connectionOf })

    expect(() => resolvePath('C:\\Users\\dev\\notes.txt')).toThrow(/registered skill folders/)
    expect(() => resolvePath('\\\\server\\share\\notes.md')).toThrow(/registered skill folders/)
  })

  it('keeps a POSIX path containing a colon on the remote connection', () => {
    const resolvePath = createPathResolver(roots, { contextOf: connectionOf })

    expect(resolvePath('/home/dev/app/C:notes.md')).toMatchObject({
      path: '/home/dev/app/C:notes.md',
      location: { connectionId: 'wsl-ubuntu', path: '/home/dev/app/C:notes.md' },
    })
  })

  it.skipIf(!isWindows)('resolves a registered host skill folder to the local connection', () => {
    const skillRoot = mkdtempSync(join(tmpdir(), 'pilot-host-skill-'))
    const skillFile = join(skillRoot, 'SKILL.md')
    writeFileSync(skillFile, '---\nname: host-skill\ndescription: Host skill\n---\n\nBody\n')

    try {
      const resolvePath = createPathResolver(roots, {
        contextOf: connectionOf,
        hostRoots: () => [skillRoot],
      })
      const resolved = resolvePath(skillFile)

      expect(resolved.location.connectionId).toBe('local')
      expect(isInside(skillRoot, resolved.path)).toBe(true)
      expect(() => resolvePath(join(tmpdir(), 'pilot-outside-skill.md'))).toThrow(
        /registered skill folders/,
      )
    } finally {
      rmSync(skillRoot, { recursive: true, force: true })
    }
  })
})
