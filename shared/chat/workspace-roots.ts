import type { WorkspaceRoot } from './chat.js'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import { nameWorkspaceRoots, type NamedRoot } from './workspace-labels.js'

export {
  nameWorkspaceRoots,
  namedRootsOfPaths,
  rootNamedBy,
  type NamedRoot,
} from './workspace-labels.js'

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
