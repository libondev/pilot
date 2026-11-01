import type { ChatModeInfo } from '../../shared/chat/chat.js'
import { parseFrontmatter } from '@earendil-works/pi-coding-agent'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { builtinModesDir } from './builtin-assets.js'

/**
 * Modes: the three shipped with the app plus whatever the user defines as `*.mode.md` files in
 * `~/.agents/modes`. Both are the same format - YAML frontmatter with `name`, `description` and
 * `tools` over a markdown body that becomes the mode's instructions - so the built-ins are edited as
 * text, in `resources/builtin/modes`, rather than as code.
 *
 * The format is Pilot's own: a mode file is not something another editor reads, so there is no
 * schema to mirror and no glue to keep it aligned with one. Modes are global: only the user's
 * `~/.agents/modes` is scanned, never the workspace, so the same list is offered in every
 * conversation.
 *
 * A `tools` list is a whitelist, but only over tools Pilot actually has: a name it does not know is
 * dropped, and a list that has nothing left imposes no restriction at all. An imported file
 * therefore degrades to a normal mode instead of locking the run out of every tool.
 *
 * A mode is two things at request time: an instructions block appended to the transcript as a system
 * message (never merged into the frozen prompt, so a switch costs no cache), and - when the mode
 * allows a set of tools - a whitelist the run enforces.
 */

export type ResolvedChatMode = {
  /** The path below `~/.agents/modes` without the suffix, or a built-in id. This is what sessions.mode stores. */
  id: string
  label: string
  description?: string
  instructions: string
  /** The file the mode was read from. */
  file?: string
  /** True for the modes shipped with the app, which live inside the package, not in `~/.agents`. */
  builtin?: boolean
  /** Present = the run is restricted to these tool names; absent = every tool is available. */
  tools?: readonly string[]
}

/** The mode a conversation falls back to when its stored id no longer resolves. */
export const defaultChatModeId = 'agent'

/** Where the user's mode files live, beside `prompts` and `skills` in the same `.agents` tree. */
export const chatModesDir = () => join(homedir(), '.agents', 'modes')

/** The suffix that marks a mode file, in a folder of its own or nested below one. */
const MODE_SUFFIX = '.mode.md'
const MAX_MODE_DEPTH = 6

/** Ids are the path below the base folder with the suffix stripped: `review`, or `team/security`. */
const idOf = (base: string, file: string) =>
  relative(base, file).replaceAll(sep, '/').slice(0, -MODE_SUFFIX.length)

const asText = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

/**
 * A `tools` list as names. YAML gives an inline list as an array and a bare value as a string, and
 * a comma-separated string is what a hand-written file tends to use.
 */
const asNames = (value: unknown): string[] => {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []

  return items.map(asText).filter((item) => item.length > 0)
}

const parseModeFile = (id: string, file: string, content: string): ResolvedChatMode | undefined => {
  const { frontmatter, body } = parseFrontmatter<Record<string, unknown>>(content)
  const instructions = body.trim()

  if (!instructions) {
    return undefined
  }

  // The label is what a user calls the mode: `name` when the file declares one, else the file name
  const label = asText(frontmatter.name) || id.split('/').at(-1) || id
  const description = asText(frontmatter.description)
  const tools = asNames(frontmatter.tools)

  return {
    id,
    label,
    ...(description ? { description } : {}),
    instructions,
    file,
    ...(tools.length ? { tools } : {}),
  }
}

/**
 * Every `.mode.md` below the base folder, with a stamp of what was walked: folder mtimes (a
 * file added, renamed or deleted moves one) and the mode files' own (an edited file moves one).
 * Comparing the stamp is what lets a cached list be dropped without watching anything.
 */
const collectModeFiles = (base: string) => {
  const files: { id: string; file: string }[] = []
  const stamps: number[] = []

  const walk = (folder: string, depth: number) => {
    if (depth > MAX_MODE_DEPTH) {
      return
    }

    let entries
    let changedAt: number

    try {
      entries = readdirSync(folder, { withFileTypes: true })
      changedAt = statSync(folder).mtimeMs
    } catch {
      // An unreadable folder loses its modes; it must not cost the conversation its run
      stamps.push(-1)
      return
    }

    stamps.push(changedAt)

    for (const entry of entries) {
      const path = join(folder, entry.name)

      if (entry.isDirectory()) {
        walk(path, depth + 1)
        continue
      }

      if (!entry.name.endsWith(MODE_SUFFIX)) {
        continue
      }

      const id = idOf(base, path)

      if (!id) {
        continue
      }

      files.push({ id, file: path })

      try {
        stamps.push(statSync(path).mtimeMs)
      } catch {
        stamps.push(-1)
      }
    }
  }

  if (existsSync(base)) {
    walk(base, 0)
  }

  // Sorted, so the list a conversation offers does not depend on the order the OS returns
  files.sort((left, right) => left.id.localeCompare(right.id))

  return { files, stamp: stamps.join('|') }
}

const scanned = new Map<string, { modes: ResolvedChatMode[]; stamp: string }>()

/** The modes below one base folder, read once per stamp and marked when they ship with the app. */
const readModes = (base: string, builtin: boolean): ResolvedChatMode[] => {
  const { files, stamp } = collectModeFiles(base)
  const cached = scanned.get(base)

  if (cached?.stamp === stamp) {
    return cached.modes
  }

  const modes: ResolvedChatMode[] = []
  const seen = new Set<string>()

  for (const { id, file } of files) {
    if (seen.has(id)) {
      continue
    }

    seen.add(id)

    try {
      const mode = parseModeFile(id, file, readFileSync(file, 'utf8'))

      if (mode) {
        modes.push(builtin ? { ...mode, builtin: true } : mode)
      }
    } catch {
      // Broken frontmatter or an unreadable file: that one mode is skipped, the others stay
    }
  }

  scanned.set(base, { modes, stamp })

  return modes
}

/**
 * The modes a conversation can run in: the ones shipped with the app, then the user's files from
 * `~/.agents`. Deduplicated by id with the first occurrence winning, so a user file never takes a
 * built-in over.
 */
export const resolveChatModes = (): ResolvedChatMode[] => {
  const modes: ResolvedChatMode[] = []
  const seen = new Set<string>()

  for (const mode of [...readModes(builtinModesDir(), true), ...readModes(chatModesDir(), false)]) {
    if (seen.has(mode.id)) {
      continue
    }

    seen.add(mode.id)
    modes.push(mode)
  }

  return modes
}

/** The mode a conversation is in, falling back to the full-tool default when its file is gone. */
export const chatModeOf = (modes: readonly ResolvedChatMode[], id: string): ResolvedChatMode =>
  modes.find((mode) => mode.id === id) ??
  modes.find((mode) => mode.id === defaultChatModeId) ??
  modes[0]

export const chatModeInfoOf = (modes: readonly ResolvedChatMode[]): ChatModeInfo[] => {
  const labels = new Map<string, number>()

  for (const mode of modes) {
    labels.set(mode.label, (labels.get(mode.label) ?? 0) + 1)
  }

  return modes.map(({ id, label, description, file, builtin, tools }) => ({
    id,
    // Two `review.mode.md` in different folders are two modes, so a shared label falls back to
    // the path; a built-in keeps its own name either way
    label: !builtin && (labels.get(label) ?? 0) > 1 ? id : label,
    builtin: builtin === true,
    ...(description ? { description } : {}),
    ...(file ? { file } : {}),
    ...(tools ? { tools } : {}),
  }))
}
