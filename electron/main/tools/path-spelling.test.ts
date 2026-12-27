import type { WorkspaceLocation } from '../../../shared/workspace/connections.js'
import type { FsProbe, WorkspaceBackend } from '../workspace/types.js'
import type { ResolvedPath } from './paths.js'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { formatPathNotes, resolveExistingPath, spellings } from './path-spelling.js'

const localResolver =
  (root: string) =>
  (raw: string): ResolvedPath => {
    const full = join(root, raw)

    return { path: full, location: { connectionId: 'local', path: full }, note: null }
  }

const remoteResolver =
  (connectionId: string, root: string) =>
  (raw: string): ResolvedPath => {
    const full = posix.isAbsolute(raw) ? raw : posix.join(root, raw)

    return { path: full, location: { connectionId, path: full }, note: null }
  }

describe('spellings', () => {
  it('keeps rawPath first and generates macOS and Unicode space variants', () => {
    const input = 'Screenshot 2024-01-01 at 10.00.00 AM.png'
    const result = spellings(input)

    expect(result[0]).toBe(input)
    expect(result).toContain('Screenshot 2024-01-01 at 10.00.00\u202FAM.png')

    const curly = spellings("Capture d'écran.png")
    expect(curly).toContain('Capture d\u2019écran.png')
    expect(curly).toContain('Capture d\u2019e\u0301cran.png')

    const wide = spellings('会議\u3000メモ.md')
    expect(wide[0]).toBe('会議\u3000メモ.md')
    expect(wide).toContain('会議 メモ.md')

    const href = 'file:///tmp/Screenshot%2010.00.00%20AM.png'
    const urlResult = spellings(href)
    expect(urlResult[0]).toBe(href)
    expect(urlResult).toContain('file:///tmp/Screenshot%2010.00.00%E2%80%AFAM.png')
  })
})

describe('resolveExistingPath', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pilot-spelling-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('prefers the exact written file when both written and variant exist', async () => {
    const written = 'Screenshot 10.00.00 AM.png'
    const variant = 'Screenshot 10.00.00\u202FAM.png'
    writeFileSync(join(dir, written), 'written')
    writeFileSync(join(dir, variant), 'variant')

    const resolved = await resolveExistingPath(written, localResolver(dir))

    expect(resolved.path).toBe(join(dir, written))
    expect(resolved.matchedSpelling).toBeNull()
  })

  it('falls back to narrow no-break space, wide space, and curly apostrophe on local disk', async () => {
    const narrow = 'Screenshot 10.00.00\u202FAM.png'
    writeFileSync(join(dir, narrow), 'shot')

    const shot = await resolveExistingPath('Screenshot 10.00.00 AM.png', localResolver(dir))
    expect(shot.path).toBe(join(dir, narrow))
    expect(shot.matchedSpelling).toBe(narrow)

    const plainSpace = '会議 メモ.md'
    writeFileSync(join(dir, plainSpace), 'note')

    const note = await resolveExistingPath('会議\u3000メモ.md', localResolver(dir))
    expect(note.path).toBe(join(dir, plainSpace))
    expect(note.matchedSpelling).toBe(plainSpace)

    const curly = 'Capture d\u2019écran.png'
    writeFileSync(join(dir, curly), 'cap')

    const cap = await resolveExistingPath("Capture d'écran.png", localResolver(dir))
    expect(cap.path).toBe(join(dir, curly))
    expect(cap.matchedSpelling).toBe(curly)
  })

  it('returns the written path when no variant exists', async () => {
    const missing = 'Screenshot 10.00.00 AM.png'
    const resolved = await resolveExistingPath(missing, localResolver(dir))

    expect(resolved.path).toBe(join(dir, missing))
    expect(resolved.matchedSpelling).toBeNull()
  })

  it('probes remote variants in a single RPC round-trip', async () => {
    const expected = '/home/dev/Screenshot 10.00.00\u202FAM.png'
    const probe = vi.fn(async (locations: readonly WorkspaceLocation[]): Promise<FsProbe[]> =>
      locations.map((loc) => ({ path: loc.path, exists: loc.path === expected })),
    )
    const backend = { fs: { probe } } as unknown as WorkspaceBackend

    const resolved = await resolveExistingPath(
      'Screenshot 10.00.00 AM.png',
      remoteResolver('wsl:test', '/home/dev'),
      { backend },
    )

    expect(probe).toHaveBeenCalledTimes(1)
    expect(resolved.path).toBe(expected)
    expect(resolved.matchedSpelling).toBe('Screenshot 10.00.00\u202FAM.png')
  })

  it('prefers the exact remote path over variants', async () => {
    const written = '/home/dev/Screenshot 10.00.00 AM.png'
    const probe = vi.fn(async (locations: readonly WorkspaceLocation[]): Promise<FsProbe[]> =>
      locations.map((loc) => ({ path: loc.path, exists: true })),
    )
    const backend = { fs: { probe } } as unknown as WorkspaceBackend

    const resolved = await resolveExistingPath(
      'Screenshot 10.00.00 AM.png',
      remoteResolver('wsl:test', '/home/dev'),
      { backend },
    )

    expect(probe).toHaveBeenCalledTimes(1)
    expect(resolved.path).toBe(written)
    expect(resolved.matchedSpelling).toBeNull()
  })

  it('returns early without probing when allowedConnection rejects the written location', async () => {
    const probe = vi.fn()
    const backend = { fs: { probe } } as unknown as WorkspaceBackend

    const resolved = await resolveExistingPath(
      'Screenshot 10.00.00 AM.png',
      remoteResolver('wsl:test', '/home/dev'),
      { backend, allowedConnection: () => false },
    )

    expect(probe).not.toHaveBeenCalled()
    expect(resolved.matchedSpelling).toBeNull()
  })

  it('skips variants that resolvePath rejects', async () => {
    const narrow = 'Screenshot 10.00.00\u202FAM.png'
    writeFileSync(join(dir, narrow), 'shot')

    const resolver = (raw: string): ResolvedPath => {
      if (raw.includes('\u202F')) {
        throw new Error('blocked')
      }

      return localResolver(dir)(raw)
    }

    const resolved = await resolveExistingPath('Screenshot 10.00.00 AM.png', resolver)

    expect(resolved.path).toBe(join(dir, 'Screenshot 10.00.00 AM.png'))
    expect(resolved.matchedSpelling).toBeNull()
  })
})

describe('formatPathNotes', () => {
  it('joins multi-root and matched-spelling notes cleanly', () => {
    expect(formatPathNotes(null, null)).toBeNull()
    expect(formatPathNotes('[app/a.ts]', null)).toBe('[app/a.ts]')
    expect(formatPathNotes(null, 'a\u202Fb.png')).toBe('[Resolved path: a\u202Fb.png]')
    expect(formatPathNotes('[app/a.ts]', 'a\u202Fb.png')).toBe(
      '[app/a.ts] [Resolved path: a\u202Fb.png]',
    )
  })
})
