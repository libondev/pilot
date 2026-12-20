import type { ConnectionId } from '../workspace/connections.js'
import type { WorkspaceRoot } from './chat.js'
import { fileNameOf } from '../core/file-name.js'
import { localConnectionId } from '../workspace/connections.js'

/**
 * A root as the model sees it. `label` is what a path may start with (`frontend/src/app.ts`), so several
 * folders are addressable without absolute paths. `connectionId` says which machine resolves the path.
 */
export type NamedRoot = {
  label: string
  path: string
  connectionId: ConnectionId
}

/** The label a workspace file gave the folder, else the folder's own name. */
export const workspaceRootLabel = (root: WorkspaceRoot) =>
  root.name?.trim() || fileNameOf(root.path) || root.path

/**
 * A repeated label gets a number; a prefix matching two folders resolves to neither of them on purpose.
 */
export const nameWorkspaceRoots = (roots: readonly WorkspaceRoot[]): NamedRoot[] => {
  const taken = new Set<string>()
  const named: NamedRoot[] = []

  for (const root of roots) {
    const label = workspaceRootLabel(root)
    let unique = label
    let suffix = 2

    while (taken.has(unique.toLowerCase())) {
      unique = `${label}-${suffix}`
      suffix += 1
    }

    taken.add(unique.toLowerCase())
    named.push({ label: unique, path: root.path, connectionId: root.connectionId })
  }

  return named
}

/** Roots that arrive without a name, as the settings page holds them. */
export const namedRootsOfPaths = (
  paths: readonly string[],
  connectionId: ConnectionId = localConnectionId,
): NamedRoot[] =>
  nameWorkspaceRoots(
    paths.map((path, index) => ({
      id: `${connectionId}:${index}:${path}`,
      connectionId,
      path,
      name: null,
    })),
  )

/** The root a path's first segment names, if any, with the segments after it. */
export const rootNamedBy = (
  roots: readonly NamedRoot[],
  value: string,
): { root: NamedRoot; rest: string[] } | null => {
  const [head, ...rest] = value.split(/[\\/]+/)
  const root = roots.find((entry) => entry.label.toLowerCase() === head.toLowerCase())

  return root ? { root, rest } : null
}
