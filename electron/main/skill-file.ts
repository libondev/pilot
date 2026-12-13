import { basename, dirname } from 'node:path'
import { isRecord } from '../../shared/core/guards.js'
import { parseFrontmatter } from './frontmatter.js'

/** What a `SKILL.md` says it is: its frontmatter name, and the folder its references resolve against. */
export type SkillFile = {
  name: string
  folder: string
}

/** A skill's name is its frontmatter's, else the folder it sits in — the rule `loadSkills` applies. */
const skillNameOf = (name: unknown, folder: string) =>
  typeof name === 'string' && name.trim() ? name.trim() : basename(folder)

/**
 * The skill a read landed on, or `null` for any other file. A `SKILL.md` without a description is not
 * one `loadSkills` would accept, so a file that merely shares the name stays a plain file.
 */
export const skillFileOf = (path: string, text: string): SkillFile | null => {
  if (basename(path).toLowerCase() !== 'skill.md') {
    return null
  }

  const folder = dirname(path)
  const { name, description } = parseFrontmatter(text).frontmatter

  if (typeof description !== 'string' || !description.trim()) {
    return null
  }

  return { name: skillNameOf(name, folder), folder }
}

/**
 * The message a manual invocation sends: the body inside the block pi's own `/skill:` sends, the
 * arguments after it. The reader picked the skill, so the body rides in the message instead of
 * costing a round trip, and it directs the model as a user message rather than as tool data.
 */
export const skillBlockOf = (skill: SkillFile & { path: string }, body: string, args = '') => {
  const block = `<skill name="${skill.name}" location="${skill.path}">\nReferences are relative to ${skill.folder}.\n\n${body}\n</skill>`

  return args ? `${block}\n\n${args}` : block
}

/** The same block built from the file on disk: empty when nothing follows its frontmatter. */
export const skillMessageOf = (name: string, path: string, file: string, args = ''): string => {
  const body = parseFrontmatter(file).body.trim()

  return body ? skillBlockOf({ name, path, folder: dirname(path) }, body, args.trim()) : ''
}

/** The skill a tool result announced; absent for every other call. */
export const skillNameOfDetails = (details: unknown): string | undefined => {
  if (!isRecord(details) || !isRecord(details.skill)) {
    return undefined
  }

  return typeof details.skill.name === 'string' && details.skill.name
    ? details.skill.name
    : undefined
}
