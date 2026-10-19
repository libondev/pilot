/** A setting is a flat string in settings.json. */
export type Settings = Record<string, string>

// Patches, never whole documents: a full write would clobber a concurrent change. null deletes a key.
export type SettingsPatch = Record<string, string | null>
