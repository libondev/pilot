import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { resolvedSkills } from './skill-sources.js'

const skillDoc = (description: string) =>
  ['---', 'description: ' + description, '---', '', '# Body'].join('\n')

const skillDir = (root: string, name: string, description = 'A skill.') => {
  const folder = join(root, name)

  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), skillDoc(description), 'utf8')

  return folder
}

const tempRoot = () => mkdtempSync(join(tmpdir(), 'pilot-skills-'))

describe('resolvedSkills', () => {
  it('gives a name to the nearest folder and marks the farther one as shadowed', () => {
    const workspace = tempRoot()
    const global = tempRoot()
    const nearest = skillDir(workspace, 'review', 'The workspace one.')
    const farther = skillDir(global, 'review', 'The global one.')

    const rows = resolvedSkills([
      { path: workspace, workspace: { id: 'w1', name: 'app' } },
      { path: global },
    ])

    expect(rows.map((row) => [row.name, row.description, row.workspace?.name ?? null])).toEqual([
      ['review', 'The workspace one.', 'app'],
      ['review', 'The global one.', null],
    ])
    expect(rows[0]?.shadowedBy).toBeUndefined()
    expect(rows[1]?.shadowedBy).toContain('review')
    expect(rows[0]?.folder).toBe(nearest)
    expect(rows[1]?.folder).toBe(farther)
  })

  it('keeps a folder that cannot be read from hiding the ones below it', () => {
    const global = tempRoot()

    skillDir(global, 'customizations')

    const rows = resolvedSkills([{ path: join(global, 'missing') }, { path: global }])

    expect(rows.map((row) => row.name)).toEqual(['customizations'])
    expect(rows[0]?.shadowedBy).toBeUndefined()
  })

  it('marks the rows an imported source offered', () => {
    const imported = tempRoot()

    skillDir(imported, 'modern-web-guidance')

    expect(resolvedSkills([{ path: imported, imported: true }])).toMatchObject([
      { name: 'modern-web-guidance', imported: true },
    ])
  })

  it('lists a file reached by two sources once', () => {
    const both = tempRoot()

    skillDir(both, 'review')

    expect(resolvedSkills([{ path: both }, { path: both, imported: true }])).toMatchObject([
      { name: 'review', imported: false },
    ])
  })
})
