import { isMac } from '../../shared/platform.js'

/** The key a `Mod` shortcut resolves to; tooltips interpolate this instead of spelling "Ctrl". */
export const modKey = isMac ? '⌘' : 'Ctrl'

export const hasModKey = (event: Pick<KeyboardEvent | MouseEvent, 'ctrlKey' | 'metaKey'>) =>
  isMac ? event.metaKey : event.ctrlKey
