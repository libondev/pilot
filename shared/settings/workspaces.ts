import { z } from 'zod'

/**
 * A saved workspace a settings page reads on behalf of: the id and name it is grouped under, and its
 * folders as opened — a `.code-workspace` contributes more than one.
 */
export type SettingsWorkspace = {
  id: string
  name: string
  roots: string[]
}

const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  roots: z.array(z.string().min(1)),
})

/** The workspaces a list call covers, dropping any entry without a root to read. */
export const parseSettingsWorkspaces = (value: unknown): SettingsWorkspace[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const parsed = workspaceSchema.safeParse(item)

        return parsed.success && parsed.data.roots.length ? [parsed.data] : []
      })
    : []
