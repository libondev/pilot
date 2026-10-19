// The settings file stays flat: every key is "module.name" and nothing is nested. The modules are
// composed here instead of typing the prefix by hand, so a new setting cannot drift onto a typo.
const moduleKey =
  <Module extends string>(module: Module) =>
  <Key extends string>(key: Key) =>
    `${module}.${key}` as const

const appearance = moduleKey('appearance')
const system = moduleKey('language')
const startup = moduleKey('startup')

export const settingsKeys = {
  appearance: {
    reduceMotion: appearance('reduceMotion'),
  },
  system: {
    locale: system('locale'),
  },
  startup: {
    restoreRoute: startup('restoreRoute'),
    lastRoute: startup('lastRoute'),
  },
} as const
