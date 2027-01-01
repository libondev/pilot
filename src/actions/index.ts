import type { AppAction } from './types.js'
import { compactAction } from './compact.js'
import { discardAction } from './discard.js'

/**
 * Application actions. They live in code because they carry capabilities; a command file can only
 * expand into a prompt. The list is also the reserved-name set: an action beats a command of the
 * same name in the slash menu.
 */
export const appActions: readonly AppAction[] = [compactAction, discardAction]

export const actionDescription = (
  name: string,
  te: (key: string) => boolean,
  t: (key: string) => string,
) => {
  const key = `chat.action.${name}`

  return te(key) ? t(key) : ''
}
