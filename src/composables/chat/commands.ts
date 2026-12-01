import type { CommandTemplate } from '../../../shared/commands/commands.js'
import type { SkillRow } from '../../../shared/settings/skills.js'
import type { AppAction } from '../../actions/types.js'
import { parseMentionHtml } from 'pxd/utils/mention-html'
import { parseCommandArgs, substituteArgs } from '../../../shared/commands/commands.js'

/** Turns a `/` command into the message it stands for; arguments are the rest of its line. */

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
 * The action a box holding nothing but one command asks for. An action has nothing to substitute, so
 * guessing could run a destructive operation the user did not mean.
 */
export const composerActionOf = (html: string, actions: readonly AppAction[]): AppAction | null => {
  const tokens = parseMentionHtml(html)
  const chips = tokens.filter(isSlashChip)
  const text = tokens
    .filter((token) => token.type === 'text')
    .map((token) => token.text)
    .join('')
    .trim()

  let name = ''

  if (chips.length === 1 && !text) {
    name = chips[0].label
  } else if (chips.length === 0 && /^\/\S+$/.test(text)) {
    name = text.slice(1)
  }

  return name ? (actions.find((action) => action.name === name) ?? null) : null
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
