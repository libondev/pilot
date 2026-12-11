// What web_browser can do, kept free of Electron so any reader can share it.

export const webBrowserName = 'web_browser'

export const browserActions = [
  'navigate',
  'snapshot',
  'click',
  'fill',
  'type',
  'press',
  'scroll',
  'screenshot',
  'wait_for',
  'upload',
  'console',
  'network',
  'back',
  'forward',
  'eval',
  'tabs',
  'show',
  'close',
] as const

export const tabActions = ['list', 'new', 'select', 'close'] as const

export const captureActions = ['start', 'read', 'stop'] as const
