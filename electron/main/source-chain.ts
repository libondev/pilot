type SourceLayer = 'workspace' | 'global' | 'imported' | 'builtin'

type DiscoverySource = {
  path: string
  layer: SourceLayer
  /** The workspace a folder belongs to; absent for global, imported and built-in folders. */
  workspace?: { id: string; name: string }
}

type LocalSource = {
  path: string
  workspace?: { id: string; name: string }
}

/** A workspace's own folders, in the order the workspaces were given. */
export const workspaceSources = (
  workspaces: readonly { id: string; name: string; roots: readonly string[] }[],
  dirOf: (root: string) => string,
): LocalSource[] =>
  workspaces.flatMap((workspace) =>
    workspace.roots.map((root) => ({
      path: dirOf(root),
      workspace: { id: workspace.id, name: workspace.name },
    })),
  )

type FirstInput = {
  winner: 'first'
  local: readonly LocalSource[]
  globalDir: string
  builtinDir: string
  imported?: readonly string[]
}

type LastInput = {
  /** The last entry wins, as a `Map.set` over the list does. */
  winner: 'last'
  local: readonly LocalSource[]
  globalDir: string
  builtinDir: string
  /** Imported folders sit above the build and below the user's own. */
  imported?: readonly string[]
}

/**
 * Every folder one kind of markdown is discovered in, in the order the caller merges it: "first wins"
 * reads nearest to furthest, "last wins" is the weakest first so iterating and setting gives the
 * nearest entry the final word.
 */
export function sourceChain(input: FirstInput): DiscoverySource[]
export function sourceChain(input: LastInput): DiscoverySource[]
export function sourceChain(input: FirstInput | LastInput): DiscoverySource[] {
  if (input.winner === 'first') {
    return [
      ...input.local.map((source) => ({ ...source, layer: 'workspace' as const })),
      { path: input.globalDir, layer: 'global' },
      ...(input.imported ?? []).map((path) => ({ path, layer: 'imported' as const })),
      { path: input.builtinDir, layer: 'builtin' },
    ]
  }

  return [
    { path: input.builtinDir, layer: 'builtin' },
    ...(input.imported ?? []).map((path) => ({ path, layer: 'imported' as const })),
    { path: input.globalDir, layer: 'global' },
    ...input.local
      .slice()
      .reverse()
      .map((source) => ({ ...source, layer: 'workspace' as const })),
  ]
}
