import type { Agent } from '../../shared/agents/profile.js'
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

it('leaves a manual-only skill out of the inherited catalog but includes it when an isolated agent picks it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pilot-skills-manual-'))
  const skills = join(root, '.agents', 'skills')
  const roots = [{ label: 'repo', path: root, connectionId: localConnectionId }]

  const write = (name: string, manual: boolean) => {
    const folder = join(skills, name)

    mkdirSync(folder, { recursive: true })
    writeFileSync(
      join(folder, 'SKILL.md'),
      [
        '---',
        `name: ${name}`,
        `description: ${name} description.`,
        ...(manual ? ['disable-model-invocation: true'] : []),
        '---',
        '',
        '# Body',
      ].join('\n'),
      'utf8',
    )
  }

  const agent = (skillNames: string[]): Agent => ({
    id: 'pick-probe',
    name: 'Pick probe',
    description: '',
    model: null,
    effort: null,
    prompt: '',
    profile: { tools: {}, skillScope: 'isolated', skillNames, instructionScope: 'inherit' },
  })

  try {
    write('auto-skill', false)
    write('manual-skill', true)

    const inherited = await skillsSnapshot(roots, null)

    expect(inherited.text).toContain('<name>auto-skill</name>')
    expect(inherited.text).not.toContain('<name>manual-skill</name>')

    const picked = await skillsSnapshot(roots, agent(['manual-skill']))

    expect(picked.text).toContain('<name>manual-skill</name>')
    expect(picked.text).not.toContain('<name>auto-skill</name>')
    expect(picked.version).not.toBe(inherited.version)

    const none = await skillsSnapshot(roots, agent([]))

    expect(none.text).toBe('')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 20_000)
