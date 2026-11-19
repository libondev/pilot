import type { HookInput } from './types.js'
import { dataDir, dataPath } from '../storage/json-file.js'

/** The paths a hook config may reference without knowing where Pilot or the workspace lives. */
export type HookVars = {
  PILOT_PROJECT_DIR: string
  PILOT_HOOKS_ROOT: string
  PILOT_HOOKS_DATA: string
  PILOT_EFFORT: string
  PILOT_REMOTE: string
}

const placeholder = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

export const hookVarsOf = (input: HookInput, cwd: string): HookVars => ({
  PILOT_PROJECT_DIR: cwd,
  PILOT_HOOKS_ROOT: dataDir(),
  PILOT_HOOKS_DATA: dataPath('hook-data'),
  PILOT_EFFORT:
    typeof input.effort === 'object' && input.effort && typeof input.effort.level === 'string'
      ? input.effort.level
      : '',
  PILOT_REMOTE: '',
})

/**
 * Substitution is limited to the names above: an unknown one is left as written, because a silently
 * emptied path is harder to diagnose than a literal that shows up in the error.
 */
export const expandPlaceholders = (text: string, vars: HookVars): string =>
  text.replace(
    placeholder,
    (match, name: string) => (vars as Record<string, string>)[name] ?? match,
  )
