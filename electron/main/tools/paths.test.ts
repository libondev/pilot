import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { createPathResolver, isInside } from './paths.js'

describe('workspace path boundaries', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pilot-paths-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('expands tilde paths to homedir and rejects tilde escapes as outside workspace', () => {
    const resolvePath = createPathResolver([{ label: 'proj', path: root }])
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
