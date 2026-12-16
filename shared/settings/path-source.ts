import { z } from 'zod'

/**
 * A path the user added by hand and the switch that keeps it listed while it is out of the run: an
 * instruction file, a command source, or one skill's own folder.
 */
export type PathSourceEntry = {
  path: string
  enabled: boolean
}

const pathSourcesSchema = z.array(
  z.object({
    path: z.string().min(1),
    enabled: z.boolean(),
  }),
)

export const pathSourceCodec = z.codec(z.array(z.any()), pathSourcesSchema, {
  decode: (raw) => pathSourcesSchema.parse(raw),
  // Copied, so an array read out of reactive state never hands a proxy to the IPC clone
  encode: (value) => value.map((entry) => ({ path: entry.path, enabled: entry.enabled })),
})
