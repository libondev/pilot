import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vite-plus/test'
import { setDataDirForTest } from '../../shared/storage/json-file.js'
import { localConnectionId } from '../../shared/workspace/connections.js'

const h = vi.hoisted(() => ({ home: '' }))

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, on: () => undefined },
  app: { getPath: () => h.home, getName: () => 'pilot', getAppPath: () => h.home },
  BrowserWindow: { getAllWindows: () => [] },
}))

const home = mkdtempSync(join(tmpdir(), 'pilot-instr-home-'))
h.home = home
setDataDirForTest(home)

const { instructionsSnapshot } = await import('./instructions.js')

afterAll(() => {
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

it('keeps an unchanged local tree and fingerprints edits and new override files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pilot-instr-root-'))
  const roots = [{ label: 'repo', path: root, connectionId: localConnectionId }]

  try {
    writeFileSync(join(root, 'AGENTS.md'), 'RULE A')

    const first = await instructionsSnapshot(roots)
    const again = await instructionsSnapshot(roots)

    expect(first.files.map((file) => file.content)).toEqual(['RULE A'])
    expect(again.fingerprint).toBe(first.fingerprint)

    writeFileSync(join(root, 'AGENTS.md'), 'RULE B CHANGED')

    const edited = await instructionsSnapshot(roots)

    expect(edited.files.map((file) => file.content)).toEqual(['RULE B CHANGED'])
    expect(edited.fingerprint).not.toBe(first.fingerprint)

    writeFileSync(join(root, 'AGENTS.override.md'), 'OVERRIDE RULE')

    const overridden = await instructionsSnapshot(roots)

    expect(overridden.files.map((file) => file.content)).toEqual(['OVERRIDE RULE'])
    expect(overridden.fingerprint).not.toBe(edited.fingerprint)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
