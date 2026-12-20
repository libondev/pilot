import { homedir } from 'node:os'
import { join } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { builtinSkillsDir } from './builtin-assets.js'
import { enabledPathSources } from './path-sources.js'

export const globalSkillsDir = () => join(homedir(), '.agents', 'skills')

/**
 * Host folders a remote workspace may read (read-only): the user's, the ones the user added, and the
 * build's. These are the only paths on this computer a remote connection's tools resolve locally.
 */
export const hostSkillRoots = (): string[] =>
  [globalSkillsDir(), ...enabledPathSources(settingsKeys.skills.files), builtinSkillsDir()].map(
    (path) => canonicalPath(path),
  )
