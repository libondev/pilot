/** A setting is a flat string in settings.json. */
export type Settings = Record<string, string>

// Patches, never whole documents: a full write would clobber a concurrent change. null deletes a key.
export type SettingsPatch = Record<string, string | null>

/** What a reader sees: the last value that could be read, plus why the file is unreadable now. */
export type FileState<T> = { value: T; error: string | null }
