import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { skillBlockOf, skillFileOf, skillMessageOf, skillNameOfDetails } from './skill-file.js'

const skillDoc = (name: string, description = 'A skill.') =>
  ['---', `name: ${name}`, `description: ${description}`, '---', '', '# Body', '', 'Do it.'].join(
    '\n',
  )

const folder = join('E:', 'skills', 'pilot-release')
const file = join(folder, 'SKILL.md')

describe('skillFileOf', () => {
  it('names a SKILL.md by its frontmatter, or by its folder without one', () => {
    expect(skillFileOf(file, skillDoc('pilot-release'))).toEqual({
      name: 'pilot-release',
      folder,
    })
    expect(skillFileOf(file, skillDoc('renamed'))?.name).toBe('renamed')
    expect(
      skillFileOf(file, ['---', 'description: A skill.', '---', '', 'Body'].join('\n')),
    ).toEqual({ name: 'pilot-release', folder })
  })

  it('leaves every other file a plain file', () => {
    expect(skillFileOf(join(folder, 'notes.md'), skillDoc('notes'))).toBeNull()
    expect(skillFileOf(file, '# No frontmatter')).toBeNull()
    expect(skillFileOf(file, ['---', 'name: bare', '---', '', 'Body'].join('\n'))).toBeNull()
  })
})

describe('skillMessageOf', () => {
  it('sends the body without its frontmatter, arguments after the block', () => {
    expect(skillMessageOf('pilot-release', file, skillDoc('pilot-release'), 'v0.0.5')).toBe(
      [
        `<skill name="pilot-release" location="${file}">`,
        `References are relative to ${folder}.`,
        '',
        '# Body',
        '',
        'Do it.',
        '</skill>',
        '',
        'v0.0.5',
      ].join('\n'),
    )
  })

  it('sends an empty string for a file with nothing below its frontmatter', () => {
    expect(skillMessageOf('pilot-release', file, '---\nname: x\n---\n')).toBe('')
  })
})

describe('skillBlockOf', () => {
  it('leaves the arguments out when there are none', () => {
    expect(skillBlockOf({ name: 'a', path: file, folder }, 'Body')).toBe(
      [
        `<skill name="a" location="${file}">`,
        `References are relative to ${folder}.`,
        '',
        'Body',
        '</skill>',
      ].join('\n'),
    )
  })
})

describe('skillNameOfDetails', () => {
  it('reads the skill a tool result announced, and nothing else', () => {
    expect(skillNameOfDetails({ skill: { name: 'a', folder } })).toBe('a')
    expect(skillNameOfDetails({ trimmed: true })).toBeUndefined()
    expect(skillNameOfDetails(undefined)).toBeUndefined()
    expect(skillNameOfDetails({ skill: { folder } })).toBeUndefined()
  })
})
