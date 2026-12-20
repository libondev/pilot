import type { CommandTemplate } from '../../../shared/commands/commands.js'
import type { SkillRow } from '../../../shared/settings/skills.js'
import { Node, parseHTML } from 'linkedom'
import { describe, expect, it, vi } from 'vite-plus/test'
import { expandComposerText } from './commands.js'

// `parseMentionHtml` reads the chip markup through the DOM the window provides; only Electron has a
// real one, so the test does the same parse with linkedom.
Object.assign(globalThis, {
  Node,
  DOMParser: class {
    parseFromString(html: string) {
      return { body: parseHTML(`<html>${html}</html>`).document.body }
    }
  },
})

const skillRow = (name: string): SkillRow => ({
  name,
  description: `${name}.`,
  path: `E:/Codes/pilot/.agents/skills/${name}/SKILL.md`,
  added: null,
  workspace: null,
  disableModelInvocation: false,
  readonly: false,
  remote: false,
})

const skill = skillRow('pilot-release')
const other = skillRow('customizations')

const template: CommandTemplate = {
  name: 'review',
  description: 'Review a diff.',
  content: 'Review $ARGUMENTS.',
  path: 'E:/Codes/pilot/.agents/commands/review.md',
  source: 'workspace',
}

const chip = (name: string) => `<mention trigger="/">/${name}</mention>`

const messageOf = (skill: SkillRow, args: string) => Promise.resolve(`[${skill.name}] ${args}`)

const targetsWith = (message: (skill: SkillRow, args: string) => Promise<string>) => ({
  templates: [template],
  skills: [skill, other],
  skillMessage: message,
})

describe('expandComposerText', () => {
  it('reads a skill typed at the start of the message and keeps its arguments', async () => {
    const message = vi.fn(messageOf)

    expect(await expandComposerText('/pilot-release v0.0.5', targetsWith(message))).toBe(
      '[pilot-release] v0.0.5',
    )
    expect(message).toHaveBeenCalledWith(skill, 'v0.0.5')
  })

  it('reads a skill picked as a chip the same way', async () => {
    const message = vi.fn(messageOf)

    expect(await expandComposerText(`${chip('pilot-release')} v0.0.5`, targetsWith(message))).toBe(
      '[pilot-release] v0.0.5',
    )
    expect(message).toHaveBeenCalledWith(skill, 'v0.0.5')
  })

  it('leaves a /name the message only mentions as text', async () => {
    const message = vi.fn(messageOf)

    expect(await expandComposerText('what does /pilot-release do?', targetsWith(message))).toBe(
      'what does /pilot-release do?',
    )
    expect(message).not.toHaveBeenCalled()
  })

  it('expands a command at any line start, keeping the text around it', async () => {
    const message = vi.fn(messageOf)
    const targets = targetsWith(message)

    expect(await expandComposerText('/review the diff', targets)).toBe('Review the diff.')
    expect(await expandComposerText('measured\n/review the diff', targets)).toBe(
      'measured\nReview the diff.',
    )
    expect(await expandComposerText('please /review the diff', targets)).toBe(
      'please Review the diff.',
    )
  })

  it('leaves a skill on a later line as text', async () => {
    const message = vi.fn(messageOf)

    expect(await expandComposerText('measured\n/pilot-release v0.0.5', targetsWith(message))).toBe(
      'measured\n/pilot-release v0.0.5',
    )
    expect(message).not.toHaveBeenCalled()
  })

  it('carries the rest of the message past the command line', async () => {
    const message = vi.fn(messageOf)

    expect(
      await expandComposerText('/pilot-release v0.0.5\nthen tell me', targetsWith(message)),
    ).toBe('[pilot-release] v0.0.5\nthen tell me')
  })

  it('opens with several skills, each given the same trailing text', async () => {
    const message = vi.fn(messageOf)

    expect(
      await expandComposerText('/pilot-release /customizations v0.0.5', targetsWith(message)),
    ).toBe('[pilot-release] v0.0.5\n\n[customizations] v0.0.5')
    expect(message.mock.calls.map(([entry, args]) => [entry.name, args])).toEqual([
      ['pilot-release', 'v0.0.5'],
      ['customizations', 'v0.0.5'],
    ])
  })

  it('chains chips and typed names alike', async () => {
    const message = vi.fn(messageOf)

    expect(
      await expandComposerText(
        `${chip('pilot-release')} /customizations v0.0.5`,
        targetsWith(message),
      ),
    ).toBe('[pilot-release] v0.0.5\n\n[customizations] v0.0.5')
  })

  it('ends the chain at the first name that names nothing', async () => {
    const message = vi.fn(messageOf)

    expect(await expandComposerText('/pilot-release /nope v0.0.5', targetsWith(message))).toBe(
      '[pilot-release] /nope v0.0.5',
    )
    expect(message).toHaveBeenCalledTimes(1)
  })

  it('opens with at most six, leaving the rest as arguments', async () => {
    const message = vi.fn(messageOf)
    const names = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']
    const targets = { templates: [], skills: names.map(skillRow), skillMessage: message }

    const expanded = await expandComposerText(
      `${names.map((name) => `/${name}`).join(' ')} go`,
      targets,
    )

    expect(message).toHaveBeenCalledTimes(6)
    expect(expanded.endsWith('/a7 go')).toBe(true)
  })

  it('passes a skill that could not be read on to the caller', async () => {
    const failure = new Error('unreadable')

    await expect(
      expandComposerText(
        '/pilot-release',
        targetsWith(() => Promise.reject(failure)),
      ),
    ).rejects.toBe(failure)
  })
})
