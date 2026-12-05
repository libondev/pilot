/**
 * Main process and CLI only: the renderer has no `process.platform`. Constants because the platform
 * cannot change while the app runs; a call would only add noise to every branch.
 */
export const isWindows = process.platform === 'win32'
export const isMac = process.platform === 'darwin'
export const isLinux = process.platform === 'linux'

export type PlatformName = 'win32' | 'darwin' | 'linux'

/** The three names the app distinguishes; another platform takes the Linux path. */
export const platformName: PlatformName =
  process.platform === 'win32' || process.platform === 'darwin' ? process.platform : 'linux'
