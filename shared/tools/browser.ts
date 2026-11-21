// What pilot_browser can do, kept free of Electron so any reader can share it.

export const pilotBrowserName = 'pilot_browser'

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
  'hide',
  'close',
] as const

export type BrowserAction = (typeof browserActions)[number]

export const tabActions = ['list', 'new', 'select', 'close'] as const

export type TabAction = (typeof tabActions)[number]

export const captureActions = ['start', 'read', 'stop'] as const

export type CaptureAction = (typeof captureActions)[number]
