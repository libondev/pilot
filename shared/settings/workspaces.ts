import type { WorkspaceLocation, WorkspaceRoot } from '../workspace/connections.js'
import { z } from 'zod'
import { localConnectionId } from '../workspace/connections.js'

/**
 * A saved workspace a settings page reads on behalf of: its name, and its folders as opened — a
 * `.code-workspace` contributes more than one. `locations` keeps each root's connection so remote
 * folders are read through their own backend; absent means every root is local.
 */
export type SettingsWorkspace = {
  id: string
  name: string
  roots: string[]
  locations?: WorkspaceLocation[]
}

const locationSchema = z.object({
  connectionId: z.string().min(1),
  path: z.string().min(1),
})

const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  roots: z.array(z.string().min(1)),
  locations: z.array(locationSchema).optional(),
})

const locationsOf = (data: z.infer<typeof workspaceSchema>): WorkspaceLocation[] | undefined => {
  if (!data.locations?.length) {
    return undefined
  }

  const byPath = new Map(data.roots.map((path) => [path, path]))
  const kept = data.locations.filter((location) => byPath.has(location.path))

  return kept.length ? kept : undefined
}

/** The workspaces a list call covers, dropping any entry without a root to read. */
export const parseSettingsWorkspaces = (value: unknown): SettingsWorkspace[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const parsed = workspaceSchema.safeParse(item)

        if (!parsed.success || !parsed.data.roots.length) {
          return []
        }

        const locations = locationsOf(parsed.data)

        return [
          {
            id: parsed.data.id,
            name: parsed.data.name,
            roots: parsed.data.roots,
            ...(locations ? { locations } : {}),
          },
        ]
      })
    : []

export const settingsWorkspaceLocations = (
  workspace: Pick<SettingsWorkspace, 'roots' | 'locations'>,
): WorkspaceLocation[] => {
  if (workspace.locations?.length) {
    return workspace.locations
  }

  return workspace.roots.map((path) => ({ connectionId: localConnectionId, path }))
}

/** The workspace roots as prompt/mention naming expects them. */
export const settingsWorkspaceRoots = (workspace: SettingsWorkspace): WorkspaceRoot[] =>
  settingsWorkspaceLocations(workspace).map((location, index) => ({
    id: `${workspace.id}:${index}:${location.connectionId}:${location.path}`,
    connectionId: location.connectionId,
    path: location.path,
    name: null,
  }))
