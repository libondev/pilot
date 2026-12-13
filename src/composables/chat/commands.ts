import type { CommandTemplate } from '../../../shared/commands/commands.js'
import type { SkillRow } from '../../../shared/settings/skills.js'
import type { AppAction } from '../../actions/types.js'
import { parseMentionHtml } from 'pxd/utils/mention-html'
import { parseCommandArgs, substituteArgs } from '../../../shared/commands/commands.js'
import { AppError } from '../../../shared/core/app-error.js'
import { electronApi } from '../../ipc/electron-api.js'

/** Turns a `/` command into the message it stands for; arguments are the rest of its line. */

type MentionTokens = ReturnType<typeof parseMentionHtml>

type ComposerTargets = {
  templates: readonly CommandTemplate[]
  skills: readonly SkillRow[]
  /** The message a skill sends, read in the app; a test hands in its own. */
  skillMessage?: (skill: SkillRow, args: string) => Promise<string>
}

type Expansion = (args: string) => Promise<string>

/**
 * The body is read in the main process, whole: the message carries the skill instead of a pointer,
 * so the model spends no round trip loading it. A skill that cannot be read throws, which keeps a
 * literal `/name` out of the model's context.
 */
const skillMessageFromApp = async (skill: SkillRow, args: string) => {
  const expanded = await electronApi?.skills.expand({ name: skill.name, path: skill.path, args })

  if (!expanded) {
    throw new AppError('skills.unreadable', { name: skill.name })
  }

  return expanded.text
}

const templateExpansion = (name: string, targets: ComposerTargets): Expansion | null => {
  const template = targets.templates.find((entry) => entry.name === name)

  return template
    ? async (args) => substituteArgs(template.content, parseCommandArgs(args.trim()))
    : null
}

const skillExpansion = (name: string, targets: ComposerTargets): Expansion | null => {
  const skill = targets.skills.find((entry) => entry.name === name)

  return skill ? (args) => (targets.skillMessage ?? skillMessageFromApp)(skill, args) : null
}

/** A chip names either kind, and a template wins a name both claim, as the menu already shows. */
const expansionNamed = (name: string, targets: ComposerTargets): Expansion | null =>
  templateExpansion(name, targets) ?? skillExpansion(name, targets)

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

/** One message may open with this many commands; past that the names are arguments, not more bodies. */
const MAX_CHAIN = 6

/** A `/name` where the message starts, with the whitespace that separates it from the next. */
const NAME_AT_START = /^\/(\S+)\s*/

/** A command a file defines counts at any line start, so a `/review` under a paragraph keeps working. */
const AT_LINE_START = /(^|\s)\/(\S+)/

/** A message that opens with commands: what precedes them, where the arguments start, what they are. */
type Chain = { prefix: string; start: number; items: Expansion[] }

/**
 * The `/name` run a message opens with, typed or picked. Each name expands with the same trailing
 * text as its arguments — `/a /b do XYZ` loads both — and the run ends at the first name that names
 * nothing, because from there the line is an argument, not another invocation.
 */
const chainAtStart = (text: string, targets: ComposerTargets): Chain | null => {
  const items: Expansion[] = []
  let start = /^\s*/.exec(text)?.[0].length ?? 0
  const prefix = text.slice(0, start)

  while (items.length < MAX_CHAIN) {
    const match = NAME_AT_START.exec(text.slice(start))
    const expand = match ? expansionNamed(match[1], targets) : null

    if (!match || !expand) {
      break
    }

    items.push(expand)
    start += match[0].length
  }

  return items.length ? { prefix, start, items } : null
}

/** A `/name` a later line starts with: only a command of a file, since a skill body is not a mention. */
type LineCommand = { prefix: string; start: number; expand: Expansion }

const lineCommandOf = (text: string, targets: ComposerTargets): LineCommand | null => {
  const line = AT_LINE_START.exec(text)
  const expand = line ? templateExpansion(line[2], targets) : null

  return line && expand
    ? {
        prefix: text.slice(0, line.index + line[1].length),
        start: line.index + line[0].length,
        expand,
      }
    : null
}

export const expandComposerText = async (
  html: string,
  targets: ComposerTargets,
): Promise<string> => {
  const tokens = parseMentionHtml(html)
  const text = textOf(tokens)

  // A message that opens with commands carries all of them; each gets the same trailing text
  const chain = chainAtStart(text, targets)

  if (chain) {
    const { line, rest } = splitLine(text.slice(chain.start))
    const expanded = await Promise.all(chain.items.map((expand) => expand(line)))

    return chain.prefix + expanded.join('\n\n') + rest
  }

  // A chip the reader dropped into a sentence is still an invocation, so it keeps expanding alone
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

      return textOf(tokens.slice(0, chip)) + (await expand(line)) + rest
    }
  }

  const line = lineCommandOf(text, targets)

  if (!line) {
    return text
  }

  const parts = splitLine(text.slice(line.start))

  return line.prefix + (await line.expand(parts.line)) + parts.rest
}
