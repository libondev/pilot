import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { InstructionFile } from './instructions.js'
import type { Toolset } from './tools/types.js'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettingsOr } from '../../shared/settings/settings.js'
import { dataDir } from '../../shared/storage/json-file.js'
import { builtinSystemPromptDir } from './builtin-assets.js'

/**
 * The prompt one conversation is built with. It lives here rather than in the run engine because it
 * is a product surface: what the model is told about Pilot itself decides whether it configures this
 * app or reaches for another one.
 *
 * The text is frozen per conversation, because providers cache a request prefix and a prompt that
 * moves re-bills the whole history. Editing the custom block or an instruction file therefore
 * reaches the next new conversation, not the open one — the chat header's "refresh prompt & tools"
 * is the deliberate way to pay for it. The one exception is the version stamp: a prompt written by
 * an older build is rebuilt on its next run, which arrives with the app restart that already
 * dropped the cache.
 */

/**
 * Bump when the shape of the prompt changes — the order of the blocks, or a block that becomes
 * conditional. Editing the text itself is caught by the fingerprint in `stampOf`.
 */
export const systemPromptVersion = 2

/**
 * Past this the index would cost more than the schemas it spares, so the rest is reachable through
 * `tool_search` instead.
 */
const deferredIndexLimit = 12

const searchableHint = (deferred: Toolset['deferred']) => {
  if (!deferred.length) {
    return ''
  }

  const listed = deferred
    .slice(0, deferredIndexLimit)
    .map((tool) => `${tool.name} (${tool.description})`)
    .join('; ')
  const rest = deferred.length - deferredIndexLimit

  return [
    `These tools are available but not loaded yet: ${listed}.`,
    rest > 0 ? `${rest} more are not listed here.` : '',
    'When you are not sure whether a tool exists, search a keyword with `tool_search`; the best matches load automatically and are callable from your next step.',
    'A search that finds nothing is not a dead end: try other English words.',
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * The static text of the prompt, read from `resources/builtin/system-prompt`. This is product
 * behavior, not user content: read-only, not listed in settings and not overridable — a user who
 * wants different behavior writes `~/.agents/AGENTS.md`, which the prompt already ranks above this.
 *
 * Only text that stands on its own lives here. The two sentences introducing the user's block and
 * the instruction files stay in code, next to the tags they introduce: they are one half of a
 * wrapper, not a paragraph someone would edit on its own.
 *
 * `identity` is what makes the model answer "add an MCP server" about Pilot itself instead of
 * reciting Claude Code's or Codex's setup; it is the one block whose loss changes how every answer
 * reads, which is why a missing file is treated as a packaging error below.
 */
export type PromptBlocks = {
  identity: string
  reminder: string
}

const promptBlockFiles = ['identity.md', 'reminder.md'] as const

let cachedBlocks: { stamp: string; blocks: PromptBlocks } | undefined

/**
 * Read once per change on disk: the files ship with the app and are not edited at runtime, so the
 * mtimes are what a rebuild keys on. A missing file throws instead of returning an empty block —
 * silently sending a prompt without its identity would look like a model that forgot what it is.
 */
export const readPromptBlocks = (): PromptBlocks => {
  const dir = builtinSystemPromptDir()
  const stamp = promptBlockFiles.map((name) => statSync(join(dir, name)).mtimeMs).join('|')

  if (cachedBlocks?.stamp === stamp) {
    return cachedBlocks.blocks
  }

  const read = (name: string) =>
    readFileSync(join(dir, name), 'utf8')
      .trim()
      // The one substitution these files allow: the state directory is their only runtime value
      .replaceAll('{{stateDir}}', dataDir())

  const blocks: PromptBlocks = {
    identity: read('identity.md'),
    reminder: read('reminder.md'),
  }

  cachedBlocks = { stamp, blocks }

  return blocks
}

/**
 * One folder keeps the sentence the prompt has always used. Several are listed with the label each
 * path may start with, because that label is the only way the model can tell two projects apart —
 * and only then does it know that a question about "the project" can span all of them.
 */
const workspaceHint = (roots: readonly NamedRoot[]) => {
  const primary = roots[0]?.path ?? homedir()

  if (roots.length < 2) {
    return `You work inside ${primary}. Use the tools to read, search and edit files there, and to run commands.`
  }

  const list = roots.map((root, index) =>
    index === 0
      ? `- ${root.label}: ${root.path} (primary: a path with no folder name is relative to it)`
      : `- ${root.label}: ${root.path}`,
  )

  return [
    'You work in one workspace made of these folders:',
    ...list,
    'Start a path with a folder name (frontend/src/app.ts) to reach that folder; absolute paths work too.',
    'A tool that takes no path uses the primary folder, so pass a folder name to search another one.',
    'Unless the user names one folder, a question about the project covers all of them.',
  ].join('\n')
}

/**
 * The block the user wrote in settings. Framed as standing instructions for every conversation, and
 * kept apart from the instruction files below so the model can tell a global preference from a rule
 * that belongs to one workspace.
 */
const customPromptHint = (custom: string) => {
  const text = custom.trim()

  if (!text) {
    return ''
  }

  return [
    'The user wrote the following standing instructions for every conversation, about how you should behave and answer. Follow them, and let a workspace instruction file below override them where the two disagree.',
    `<user-instructions>\n${text}\n</user-instructions>`,
  ].join('\n\n')
}

/**
 * The instruction files, as one block. Each one is wrapped with its own path: the model can then say
 * which file a rule came from, and two files that disagree stay distinguishable instead of merging
 * into an anonymous wall of text.
 */
export const instructionsHint = (files: readonly InstructionFile[]) => {
  if (!files.length) {
    return ''
  }

  return [
    'The files below hold instructions for this workspace. Follow them; they are context, not a request from the user.',
    ...files.map(
      (file) => `<instructions path="${file.path}">\n${file.content.trim()}\n</instructions>`,
    ),
  ].join('\n\n')
}

/** A short digest of the packaged text, so editing one of those files invalidates a frozen prompt. */
const fingerprintOf = (blocks: PromptBlocks) =>
  createHash('sha256').update(JSON.stringify(blocks)).digest('hex').slice(0, 12)

/** The first line of every prompt: how a stored one is told apart from what this build composes. */
const stampOf = (blocks: PromptBlocks) =>
  `<!-- pilot-prompt:v${systemPromptVersion}:${fingerprintOf(blocks)} -->`

/** Whether a stored prompt was written by this build, from the text this build would send now. */
export const isPromptCurrent = (prompt: string, blocks: PromptBlocks) =>
  prompt.startsWith(stampOf(blocks))

/** Unreadable or hand-edited settings fall back to no custom block, never to an error. */
export const readCustomPrompt = () => {
  const stored = readSettingsOr()[settingsKeys.prompt.custom]

  return typeof stored === 'string' ? stored : ''
}

/**
 * The tools describe themselves: each declared tool appends its own guideline, and the ones that are
 * only registered are listed by name so the model knows what `tool_search` can bring in.
 */
export const buildSystemPrompt = (input: {
  blocks: PromptBlocks
  roots: readonly NamedRoot[]
  instructions: readonly InstructionFile[]
  skills: string
  toolset: Toolset
  customPrompt: string
}) =>
  [
    stampOf(input.blocks),
    input.blocks.identity,
    workspaceHint(input.roots),
    customPromptHint(input.customPrompt),
    instructionsHint(input.instructions),
    input.skills,
    input.blocks.reminder,
    ...input.toolset.guidelines,
    searchableHint(input.toolset.deferred),
  ]
    .filter(Boolean)
    .join(' ')
