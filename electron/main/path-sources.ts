import type { PathSourceEntry } from '../../shared/settings/path-source.js'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { pathSourceCodec } from '../../shared/settings/path-source.js'
import { currentSettings } from './settings-store.js'

/** The stored entries for one list: the settings page shows them all, a run reads only some. */
export const pathSourceEntries = (key: string): PathSourceEntry[] => {
  const raw = currentSettings()[key]

  return Array.isArray(raw) ? pathSourceCodec.decode(raw) : []
}

/** The enabled ones as real paths: the spelling in the file is cosmetic, the file is what is read. */
export const enabledPathSources = (key: string): string[] =>
  pathSourceEntries(key)
    .filter((entry) => entry.enabled)
    .map((entry) => canonicalPath(entry.path))
