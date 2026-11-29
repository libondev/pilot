/** One JSON value, which is what a settings file can hold. */
export type SettingsValue =
  | null
  | boolean
  | number
  | string
  | SettingsValue[]
  | { [key: string]: SettingsValue }

/** A setting lives under a flat "module.name" key; the value is any JSON, and the codec decides. */
export type Settings = Record<string, SettingsValue>

// Patches, never whole documents: a full write would clobber a concurrent change. null deletes a key.
export type SettingsPatch = Record<string, SettingsValue>

/** What a reader sees: the last value that could be read, plus why the file is unreadable now. */
export type FileState<T> = { value: T; error: string | null }
