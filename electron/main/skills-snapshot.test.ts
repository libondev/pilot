import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  shell: { trashItem: async () => undefined, openPath: async () => '' },
}))

const home = mkdtempSync(join(tmpdir(), 'pilot-skills-home-'))
h.home = home
setDataDirForTest(home)

const { skillsSnapshot } = await import('./skills.js')

afterAll(() => {
  setDataDirForTest(undefined)
  rmSync(home, { recursive: true, force: true })
})

const skillDoc = (description: string) =>
  ['---', 'description: ' + description, '---', '', '# Body'].join('\n')

it('keeps the skills version while nothing changed and follows edits, additions and removals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pilot-skills-snap-'))
  const skills = join(root, '.agents', 'skills')
  const folder = join(skills, 'gate-probe-skill')
  const roots = [{ label: 'repo', path: root, connectionId: localConnectionId }]

  try {
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'SKILL.md'), skillDoc('First description.'), 'utf8')

    const first = await skillsSnapshot(roots, null)
    const again = await skillsSnapshot(roots, null)

    expect(first.text).toContain('<name>gate-probe-skill</name>')
    expect(again).toEqual(first)

    writeFileSync(join(folder, 'SKILL.md'), skillDoc('Second description.'), 'utf8')

    const edited = await skillsSnapshot(roots, null)

    expect(edited.version).not.toBe(first.version)
    expect(edited.text).toContain('Second description.')

    // A new folder moves the source directory's mtime without touching the existing skill
    const added = join(skills, 'gate-probe-second')
    mkdirSync(added, { recursive: true })
    writeFileSync(join(added, 'SKILL.md'), skillDoc('Added later.'), 'utf8')

    const grown = await skillsSnapshot(roots, null)

    expect(grown.version).not.toBe(edited.version)
    expect(grown.text).toContain('<name>gate-probe-second</name>')

    rmSync(added, { recursive: true, force: true })

    const shrunk = await skillsSnapshot(roots, null)

    expect(shrunk.version).not.toBe(grown.version)
    expect(shrunk.text).not.toContain('<name>gate-probe-second</name>')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 20_000)
