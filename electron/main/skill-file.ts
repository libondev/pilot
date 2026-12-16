import { dirname } from 'node:path'
import { parseFrontmatter } from './frontmatter.js'

/** What a `SKILL.md` says it is: its frontmatter name, and the folder its references resolve against. */
export type SkillFile = {
  name: string
  folder: string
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
