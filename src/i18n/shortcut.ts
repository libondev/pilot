/**
 * The key name a `Mod` shortcut resolves to: Command on macOS, Control elsewhere. Tooltips name the
 * key the user actually presses, so they interpolate this rather than spelling "Ctrl" into a catalog.
 */
export const modKey = /Mac/i.test(navigator.userAgent) ? '⌘' : 'Ctrl'
