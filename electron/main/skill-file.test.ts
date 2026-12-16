import { join } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { skillBlockOf, skillMessageOf } from './skill-file.js'

const skillDoc = (name: string, description = 'A skill.') =>
  ['---', `name: ${name}`, `description: ${description}`, '---', '', '# Body', '', 'Do it.'].join(
    '\n',
  )

const folder = join('E:', 'skills', 'pilot-release')
const file = join(folder, 'SKILL.md')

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
