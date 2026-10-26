// One list for the settings page: the sidebar renders it, the settings file remembers the last
// entry and a link may name one in the query.
export const settingsSections = [
  'general',
  'appearance',
  'tools',
  'instructions',
  'providers',
] as const

export type SettingsSection = (typeof settingsSections)[number]

export const isSettingsSection = (value: unknown): value is SettingsSection =>
  settingsSections.includes(value as SettingsSection)
