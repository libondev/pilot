import type { WorkspaceRoot } from './chat.js'
import { homedir } from 'node:os'
import { basename } from 'node:path'

/**
 * A root as the model sees it. `label` is what a path may start with (`frontend/src/app.ts`), so several
 * folders are addressable without absolute paths.
 */
export type NamedRoot = {
  label: string
  path: string
}

/** The label a workspace file gave the folder, else the folder's own name. */
const labelOf = (root: WorkspaceRoot) => root.name?.trim() || basename(root.path) || root.path

/**
 * A repeated label gets a number; a prefix matching two folders resolves to neither of them on purpose.
 */
export const nameWorkspaceRoots = (roots: readonly WorkspaceRoot[]): NamedRoot[] => {
  const taken = new Set<string>()
  const named: NamedRoot[] = []

  for (const root of roots) {
    const label = labelOf(root)
    let unique = label
    let suffix = 2

    while (taken.has(unique.toLowerCase())) {
      unique = `${label}-${suffix}`
      suffix += 1
    }

    taken.add(unique.toLowerCase())
    named.push({ label: unique, path: root.path })
  }

  return named
}

/** The home folder is always `home`; another folder is named like any other root. */
const fallbackLabel = (path: string) => (path === homedir() ? 'home' : basename(path) || path)

/**
 * What a run and a mention both address: the named roots, or `fallback` when the conversation is filed
 * under no workspace or its folder is gone.
 */
export const namedRootsOrHome = (
  roots: readonly WorkspaceRoot[],
  fallback = homedir(),
): NamedRoot[] => {
  const named = nameWorkspaceRoots(roots)

  return named.length ? named : [{ label: fallbackLabel(fallback), path: fallback }]
}
