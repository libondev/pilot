import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { resolvedSkillsAsync, isSkillFolder, skillTrashTarget } from './skill-sources.js'
import { invalidatePromptInputs } from './workspace/locations.js'

const skillDoc = (description: string) =>
  ['---', 'description: ' + description, '---', '', '# Body'].join('\n')

const skillDir = (root: string, name: string, description = 'A skill.') => {
  const folder = join(root, name)

  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), skillDoc(description), 'utf8')

  return folder
}

const tempRoot = () => mkdtempSync(join(tmpdir(), 'pilot-skills-'))

describe('resolvedSkillsAsync', async () => {
  it('gives a name to the nearest folder and marks the farther one as shadowed', async () => {
    const workspace = tempRoot()
    const global = tempRoot()
    const nearest = skillDir(workspace, 'review', 'The workspace one.')
    const farther = skillDir(global, 'review', 'The global one.')

    const rows = await resolvedSkillsAsync([
      [{ path: workspace, workspace: { id: 'w1', name: 'app' } }, { path: global }],
    ])

    expect(rows.map((row) => [row.name, row.description, row.workspace?.name ?? null])).toEqual([
      ['review', 'The workspace one.', 'app'],
      ['review', 'The global one.', null],
    ])
    expect(rows[0]?.shadowedBy).toBeUndefined()
    expect(rows[1]?.shadowedBy).toContain('review')
    expect(rows[0]?.folder).toBe(canonicalPath(nearest))
    expect(rows[1]?.folder).toBe(canonicalPath(farther))
  })

  it('does not let one workspace shadow another workspace with the same name', async () => {
    const a = tempRoot()
    const b = tempRoot()
    const global = tempRoot()

    skillDir(a, 'find-skills', 'From A.')
    skillDir(b, 'find-skills', 'From B.')
    skillDir(global, 'find-skills', 'From global.')

    const rows = await resolvedSkillsAsync([
      [{ path: a, workspace: { id: 'a', name: 'A' } }, { path: global }],
      [{ path: b, workspace: { id: 'b', name: 'B' } }, { path: global }],
    ])

    expect(
      rows.map((row) => [row.workspace?.name ?? null, row.description, Boolean(row.shadowedBy)]),
    ).toEqual([
      ['A', 'From A.', false],
      [null, 'From global.', true],
      ['B', 'From B.', false],
    ])
  })

  it('keeps a shared skill unmarked while one workspace still reads it', async () => {
    const a = tempRoot()
    const b = tempRoot()
    const global = tempRoot()

    skillDir(a, 'find-skills', 'From A.')
    skillDir(global, 'find-skills', 'From global.')

    const rows = await resolvedSkillsAsync([
      [{ path: a, workspace: { id: 'a', name: 'A' } }, { path: global }],
      [{ path: b, workspace: { id: 'b', name: 'B' } }, { path: global }],
    ])

    expect(rows.map((row) => [row.workspace?.name ?? null, Boolean(row.shadowedBy)])).toEqual([
      ['A', false],
      [null, false],
    ])
  })

  it('keeps a folder that cannot be read from hiding the ones below it', async () => {
    const global = tempRoot()

    skillDir(global, 'customizations')

    const rows = await resolvedSkillsAsync([[{ path: join(global, 'missing') }, { path: global }]])

    expect(rows.map((row) => row.name)).toEqual(['customizations'])
    expect(rows[0]?.shadowedBy).toBeUndefined()
  })

  it('marks the rows the user added as their own folder', async () => {
    const added = tempRoot()

    skillDir(added, 'modern-web-guidance')

    expect(await resolvedSkillsAsync([[{ path: added, added: true }]])).toMatchObject([
      { name: 'modern-web-guidance', added: true },
    ])
  })

  it('lists a file reached by two sources once', async () => {
    const both = tempRoot()

    skillDir(both, 'review')

    expect(
      await resolvedSkillsAsync([[{ path: both }, { path: both, added: true }]]),
    ).toMatchObject([{ name: 'review', added: false }])
  })

  it('reads one skill from an added folder and reports that folder as its root', async () => {
    const parent = tempRoot()
    const one = skillDir(parent, 'pdf-tools')
    const two = skillDir(parent, 'review')

    const rows = await resolvedSkillsAsync([
      [
        { path: one, added: true },
        { path: two, added: true },
      ],
    ])

    expect(rows.map((row) => [row.name, row.added, row.root])).toEqual([
      ['pdf-tools', true, canonicalPath(one)],
      ['review', true, canonicalPath(two)],
    ])
  })
})

describe('catalog cache', async () => {
  it('follows edits and added or removed skill folders', async () => {
    const root = tempRoot()
    const folder = skillDir(root, 'review', 'First.')
    const first = await resolvedSkillsAsync([[{ path: root }]])

    expect(first.map((row) => [row.name, row.description])).toEqual([['review', 'First.']])

    writeFileSync(join(folder, 'SKILL.md'), skillDoc('Second description.'), 'utf8')

    expect(await resolvedSkillsAsync([[{ path: root }]])).toMatchObject([
      { name: 'review', description: 'Second description.' },
    ])

    skillDir(root, 'later-skill', 'Added later.')

    expect((await resolvedSkillsAsync([[{ path: root }]])).map((row) => row.name).sort()).toEqual([
      'later-skill',
      'review',
    ])

    rmSync(join(root, 'later-skill'), { recursive: true, force: true })

    expect((await resolvedSkillsAsync([[{ path: root }]])).map((row) => row.name)).toEqual([
      'review',
    ])
  })

  it('clears catalogs on full invalidation and keeps working after a scoped one', async () => {
    const root = tempRoot()
    const folder = skillDir(root, 'review', 'Before.')

    await resolvedSkillsAsync([[{ path: root }]])
    invalidatePromptInputs()
    writeFileSync(join(folder, 'SKILL.md'), skillDoc('After clearing.'), 'utf8')

    expect(await resolvedSkillsAsync([[{ path: root }]])).toMatchObject([
      { name: 'review', description: 'After clearing.' },
    ])

    invalidatePromptInputs(['settings.section'])
    writeFileSync(join(folder, 'SKILL.md'), skillDoc('After scoped invalidation.'), 'utf8')

    expect(await resolvedSkillsAsync([[{ path: root }]])).toMatchObject([
      { name: 'review', description: 'After scoped invalidation.' },
    ])
  })

  it('sees a skill added inside a nested group directory', async () => {
    const root = tempRoot()

    skillDir(root, join('group', 'a'), 'First.')

    expect(await resolvedSkillsAsync([[{ path: root }]])).toMatchObject([{ name: 'a' }])

    skillDir(root, join('group', 'b'), 'Added to the group.')

    expect((await resolvedSkillsAsync([[{ path: root }]])).map((row) => row.name).sort()).toEqual([
      'a',
      'b',
    ])
  })

  it('sees SKILL.md created inside a directory that was empty on first read', async () => {
    const root = tempRoot()
    const empty = join(root, 'empty')

    mkdirSync(empty, { recursive: true })
    expect(await resolvedSkillsAsync([[{ path: root }]])).toEqual([])

    writeFileSync(join(empty, 'SKILL.md'), skillDoc('Written into the empty folder.'), 'utf8')

    expect(await resolvedSkillsAsync([[{ path: root }]])).toMatchObject([
      { name: 'empty', description: 'Written into the empty folder.' },
    ])
  })

  it('sees a skipped SKILL.md once its frontmatter is fixed', async () => {
    const root = tempRoot()
    const folder = join(root, 'broken')

    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'SKILL.md'), '---\nname: broken\n---\n# Body\n', 'utf8')
    expect(await resolvedSkillsAsync([[{ path: root }]])).toEqual([])

    writeFileSync(
      join(folder, 'SKILL.md'),
      skillDoc('A description added after the first read.'),
      'utf8',
    )

    expect(await resolvedSkillsAsync([[{ path: root }]])).toMatchObject([
      { name: 'broken', description: 'A description added after the first read.' },
    ])
  })
})

describe('isSkillFolder', async () => {
  it('takes a folder holding SKILL.md and refuses a folder of skills', async () => {
    const parent = tempRoot()
    const skill = skillDir(parent, 'review')

    expect(isSkillFolder(skill)).toBe(true)
    expect(isSkillFolder(parent)).toBe(false)
  })

  it('refuses a path that is not there', async () => {
    expect(isSkillFolder(join(tempRoot(), 'missing'))).toBe(false)
  })
})

describe('skillTrashTarget', async () => {
  it('takes the whole skill folder for a skill that sits inside its source', async () => {
    const root = tempRoot()
    const folder = skillDir(root, 'review')

    expect(skillTrashTarget((await resolvedSkillsAsync([[{ path: root }]]))[0]!)).toBe(
      canonicalPath(folder),
    )
  })

  it('takes only the file for a skill the source root holds beside others', async () => {
    const root = tempRoot()
    const file = join(root, 'notes.md')

    writeFileSync(file, skillDoc('Notes.'), 'utf8')

    expect(skillTrashTarget((await resolvedSkillsAsync([[{ path: root }]]))[0]!)).toBe(
      canonicalPath(file),
    )
  })

  it('takes only the file when the source root is itself the skill folder', async () => {
    const root = tempRoot()

    writeFileSync(join(root, 'SKILL.md'), skillDoc('A source that is one skill.'), 'utf8')

    expect(skillTrashTarget((await resolvedSkillsAsync([[{ path: root }]]))[0]!)).toBe(
      canonicalPath(join(root, 'SKILL.md')),
    )
  })
})
