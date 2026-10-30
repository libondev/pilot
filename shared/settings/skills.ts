import { z } from 'zod'

/**
 * A skill source the user imported — a directory of skills or a single skill file — plus the switch
 * that keeps it listed while it is out of the prompt. pi's own defaults (`~/.agents/skills`, the
 * workspace's `.pi/skills`) are discovered rather than listed.
 */
export type SkillSourceEntry = {
  path: string
  enabled: boolean
}

/** What the settings page needs per row: which skills a source holds, or why it holds none. */
export type SkillSourceInfo = {
  path: string
  names: string[]
  /** Set when the source could not be read at all; `names` is then empty for a different reason. */
  error?: string
}

/** One skill as the settings page lists it: what enters the prompt, wherever it came from. */
export type SkillRow = {
  name: string
  description: string
  path: string
  /** True when the skill came from a default directory rather than an imported source. */
  auto: boolean
  disableModelInvocation: boolean
}

const entrySchema = z.object({ path: z.string().min(1), enabled: z.boolean() })

/** Same rules as the instruction list: a broken entry is dropped, a repeated path keeps its first. */
export const parseSkillSources = (value: unknown): SkillSourceEntry[] => {
  const entries: SkillSourceEntry[] = []

  if (!Array.isArray(value)) {
    return entries
  }

  const seen = new Set<string>()

  for (const item of value) {
    const parsed = entrySchema.safeParse(item)

    if (!parsed.success || seen.has(parsed.data.path)) {
      continue
    }

    seen.add(parsed.data.path)
    entries.push({ path: parsed.data.path, enabled: parsed.data.enabled })
  }

  return entries
}

export const skillSourcesCodec = z.codec(z.array(z.any()), z.array(entrySchema), {
  decode: (raw) => parseSkillSources(raw),
  // Copied, so an array read out of reactive state never hands a proxy to the IPC clone
  encode: (value) => value.map((entry) => ({ path: entry.path, enabled: entry.enabled })),
})
