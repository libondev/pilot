import { z } from 'zod'

/**
 * A markdown file whose contents are injected into the system prompt, plus the switch that keeps it
 * listed while it is out of the prompt. Markdown is a convention rather than a requirement: what
 * matters is that the user chose the file, so a file with any name works.
 */
export type InstructionFileEntry = {
  path: string
  enabled: boolean
}

/** What the settings page needs per row: the file behind a path, and what it costs in the prompt. */
export type InstructionFileInfo = {
  path: string
  name: string
  bytes: number
  tokens: number
  /** False when the file is gone or unreadable; the row says so instead of vanishing. */
  available: boolean
}

/** Where a discovered file sits in the workspace chain: a root's own file overrides its ancestors'. */
export type InstructionTier = 'ancestor' | 'root'

/**
 * A file the workspace chain picks up on its own, weakest first. It is not in the user's list: it
 * applies by existing, and the settings page shows it read-only so the list matches the prompt.
 */
export type DiscoveredInstructionFile = {
  path: string
  name: string
  tier: InstructionTier
  available: boolean
}

/** A root's own instruction file, which needs no entry in the list: it is there, so it applies. */
export const workspaceInstructionFile = 'AGENTS.md'

const entrySchema = z.object({ path: z.string().min(1), enabled: z.boolean() })

/**
 * A stored list can be hand-edited or written by a newer build, so an entry that makes no sense is
 * dropped instead of taking the whole list with it. A path listed twice keeps its first entry, which
 * is what makes adding the same file again a no-op rather than a second copy in the prompt.
 */
export const parseInstructionFiles = (value: unknown): InstructionFileEntry[] => {
  const entries: InstructionFileEntry[] = []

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

export const instructionFilesCodec = z.codec(z.array(z.any()), z.array(entrySchema), {
  decode: (raw) => parseInstructionFiles(raw),
  // Copied, so an array read out of reactive state never hands a proxy to the IPC clone
  encode: (value) => value.map((entry) => ({ path: entry.path, enabled: entry.enabled })),
})
