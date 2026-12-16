import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { resolvedSkills, isSkillFolder, skillTrashTarget } from './skill-sources.js'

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

  it('marks the rows the user added as their own folder', () => {
    const added = tempRoot()

    skillDir(added, 'modern-web-guidance')

    expect(resolvedSkills([{ path: added, added: true }])).toMatchObject([
      { name: 'modern-web-guidance', added: true },
    ])
  })

  it('lists a file reached by two sources once', () => {
    const both = tempRoot()

    skillDir(both, 'review')

    expect(resolvedSkills([{ path: both }, { path: both, added: true }])).toMatchObject([
      { name: 'review', added: false },
    ])
  })

  it('reads one skill from an added folder and reports that folder as its root', () => {
    const parent = tempRoot()
    const one = skillDir(parent, 'pdf-tools')
    const two = skillDir(parent, 'review')

    const rows = resolvedSkills([{ path: one, added: true }, { path: two, added: true }])

    expect(rows.map((row) => [row.name, row.added, row.root])).toEqual([
      ['pdf-tools', true, canonicalPath(one)],
      ['review', true, canonicalPath(two)],
    ])
  })
})

describe('isSkillFolder', () => {
  it('takes a folder holding SKILL.md and refuses a folder of skills', () => {
    const parent = tempRoot()
    const skill = skillDir(parent, 'review')

    expect(isSkillFolder(skill)).toBe(true)
    expect(isSkillFolder(parent)).toBe(false)
  })

  it('refuses a path that is not there', () => {
    expect(isSkillFolder(join(tempRoot(), 'missing'))).toBe(false)
  })
})

describe('skillTrashTarget', () => {
  it('takes the whole skill folder for a skill that sits inside its source', () => {
    const root = tempRoot()
    const folder = skillDir(root, 'review')

    expect(skillTrashTarget(resolvedSkills([{ path: root }])[0]!)).toBe(canonicalPath(folder))
  })

  it('takes only the file for a skill the source root holds beside others', () => {
    const root = tempRoot()
    const file = join(root, 'notes.md')

    writeFileSync(file, skillDoc('Notes.'), 'utf8')

    expect(skillTrashTarget(resolvedSkills([{ path: root }])[0]!)).toBe(canonicalPath(file))
  })

  it('takes only the file when the source root is itself the skill folder', () => {
    const root = tempRoot()

    writeFileSync(join(root, 'SKILL.md'), skillDoc('A source that is one skill.'), 'utf8')

    expect(skillTrashTarget(resolvedSkills([{ path: root }])[0]!)).toBe(
      canonicalPath(join(root, 'SKILL.md')),
    )
  })
})
