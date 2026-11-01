import { z } from 'zod'

/**
 * A path the user added by hand — an instruction file, a skill source or a command source — plus the
 * switch that keeps it listed while it is out of the prompt. The three lists store the same shape and
 * obey the same rules, so they are read by the same code: a broken entry is dropped rather than
 * taking the list with it, and a repeated path keeps its first entry, which is what makes adding the
 * same path twice a no-op instead of a second copy in the prompt.
 */
export type PathSourceEntry = {
  path: string
  enabled: boolean
}

export const pathSourceSchema = z.object({ path: z.string().min(1), enabled: z.boolean() })

export const parsePathSources = (value: unknown): PathSourceEntry[] => {
  const entries: PathSourceEntry[] = []

  if (!Array.isArray(value)) {
    return entries
  }

  const seen = new Set<string>()

  for (const item of value) {
    const parsed = pathSourceSchema.safeParse(item)

    if (!parsed.success || seen.has(parsed.data.path)) {
      continue
    }

    seen.add(parsed.data.path)
    entries.push(parsed.data)
  }

  return entries
}

export const pathSourceCodec = z.codec(z.array(z.any()), z.array(pathSourceSchema), {
  decode: (raw) => parsePathSources(raw),
  // Copied, so an array read out of reactive state never hands a proxy to the IPC clone
  encode: (value) => value.map((entry) => ({ path: entry.path, enabled: entry.enabled })),
})
