import { z } from 'zod'

/** What the settings page needs per row: which skills a source holds, or why it holds none. */
export type SkillSourceInfo = {
  path: string
  names: string[]
  /** Set when the source could not be read at all; `names` is then empty for a different reason. */
  error?: string
}

/**
 * A saved workspace the settings page groups skills under. `roots` are its folders as opened; the
 * `.agents/skills` of each one is where that workspace keeps its own skills.
 */
export type SkillWorkspace = {
  id: string
  name: string
  roots: string[]
}

/** One skill as the settings page lists it: what enters the prompt, wherever it came from. */
export type SkillRow = {
  name: string
  description: string
  path: string
  /** True when the skill came from a default directory rather than an imported source. */
  auto: boolean
  /**
   * The workspace the skill belongs to, or `null` when every workspace offers it. A workspace's
   * skills are only in that workspace's prompt, so the column is what tells the two kinds apart.
   */
  workspace: { id: string; name: string } | null
  /** `true` keeps the skill out of the prompt: the model cannot find it, `/name` still can. */
  disableModelInvocation: boolean
  /** The skills the build ships live inside the app bundle, so their switch cannot be written. */
  readonly: boolean
}

const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  roots: z.array(z.string().min(1)),
})

/** The workspaces a `skills.list` call covers, dropping any entry without a root to read. */
export const parseSkillWorkspaces = (value: unknown): SkillWorkspace[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const parsed = workspaceSchema.safeParse(item)

        return parsed.success && parsed.data.roots.length ? [parsed.data] : []
      })
    : []
