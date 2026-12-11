type PlatformName = 'win32' | 'darwin' | 'linux'

type PlatformGlobals = {
  process?: { platform?: string }
  navigator?: { userAgent?: string }
}

// Read through globalThis so the same module type-checks in both Node and renderer builds.
const detectPlatform = (): PlatformName => {
  const { process: proc, navigator: nav } = globalThis as PlatformGlobals
  const raw = proc?.platform

  if (raw === 'win32' || raw === 'darwin') {
    return raw
  }

  if (raw) {
    return 'linux'
  }

  const ua = nav?.userAgent ?? ''

  if (/Mac/i.test(ua)) {
    return 'darwin'
  }

  if (/Win/i.test(ua)) {
    return 'win32'
  }

  return 'linux'
}

/** The three names the app distinguishes; another platform takes the Linux path. */
export const platformName: PlatformName = detectPlatform()

export const isWindows = platformName === 'win32'
export const isMac = platformName === 'darwin'
export const isLinux = platformName === 'linux'
