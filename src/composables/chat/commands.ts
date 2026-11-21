import type { CommandTemplate } from '../../../shared/commands/commands.js'
import type { SkillRow } from '../../../shared/settings/skills.js'
import { parseMentionHtml } from 'pxd/utils/mention-html'
import {
  parseCommandArgs,
  substituteArgs,
  type CommandAction,
} from '../../../shared/commands/commands.js'

/**
 * Turns a `/` command into the message it stands for. The command may be a chip the popover inserted
 * or plain text typed by hand; either way its arguments are the rest of its line, so a break ends
 * them and the lines after it survive untouched.
 *
 * A name is a prompt template first and a skill second: the template is what the user wrote for this
 * shorthand, the skill is a file the model reads on demand.
 */

type MentionTokens = ReturnType<typeof parseMentionHtml>

export type ComposerTargets = {
  templates: readonly CommandTemplate[]
  skills: readonly SkillRow[]
}

type Expansion = (args: string) => string

/** Nothing to hang the arguments on: the model already knows the workspace from the system prompt. */
const skillExpansion =
  (skill: SkillRow): Expansion =>
  (args) => {
    const instruction = `Read and follow the skill "${skill.name}" at ${skill.path}.`

    return args.trim() ? `${instruction}\n\n${args.trim()}` : instruction
  }

const expansionNamed = (name: string, targets: ComposerTargets): Expansion | null => {
  const template = targets.templates.find((entry) => entry.name === name)

  if (template) {
    return (args) => substituteArgs(template.content, parseCommandArgs(args.trim()))
  }

  const skill = targets.skills.find((entry) => entry.name === name)

  return skill ? skillExpansion(skill) : null
}

const textOf = (tokens: MentionTokens): string =>
  tokens
    .map((token) => (token.type === 'text' ? token.text : `${token.trigger}${token.label}`))
    .join('')

type MentionToken = MentionTokens[number]

const isSlashChip = (token: MentionToken): token is Extract<MentionToken, { type: 'mention' }> =>
  token.type === 'mention' && token.trigger === '/'

/**
 * The action a box holding nothing but one command asks for. A command with arguments or anything
 * else beside it stays text: an action has nothing to substitute, and guessing would run a
 * destructive call the user did not mean.
 */
export const composerActionOf = (html: string, targets: ComposerTargets): CommandAction | null => {
  const tokens = parseMentionHtml(html)
  const chips = tokens.filter(isSlashChip)
  const text = tokens
    .filter((token) => token.type === 'text')
    .map((token) => token.text)
    .join('')
    .trim()

  const name =
    chips.length === 1 && !text
      ? chips[0].label
      : chips.length === 0 && /^\/\S+$/.test(text)
        ? text.slice(1)
        : ''

  if (!name) {
    return null
  }

  return targets.templates.find((entry) => entry.name === name)?.action ?? null
}

const splitLine = (text: string): { line: string; rest: string } => {
  const index = text.indexOf('\n')

  return index < 0
    ? { line: text, rest: '' }
    : { line: text.slice(0, index), rest: text.slice(index) }
}

/**
 * Only a chip or a command at a line start / after whitespace expands, so a path like `src/main`
 * never turns into one by accident.
 */
const PLAIN_COMMAND = /(^|\s)\/(\S+)/

export const expandComposerText = (html: string, targets: ComposerTargets): string => {
  const tokens = parseMentionHtml(html)
  const chip = tokens.findIndex(
    (token) =>
      token.type === 'mention' &&
      token.trigger === '/' &&
      expansionNamed(token.label, targets) !== null,
  )
  const chipToken = tokens[chip]

  if (chipToken?.type === 'mention') {
    const expand = expansionNamed(chipToken.label, targets)

    if (expand) {
      const { line, rest } = splitLine(textOf(tokens.slice(chip + 1)))

      return textOf(tokens.slice(0, chip)) + expand(line) + rest
    }
  }

  const text = textOf(tokens)
  const match = PLAIN_COMMAND.exec(text)
  const expand = match ? expansionNamed(match[2], targets) : null

  if (!match || !expand) {
    return text
  }

  const start = match.index + match[1].length
  const { line, rest } = splitLine(text.slice(start + match[2].length + 1))

  return text.slice(0, start) + expand(line) + rest
}
