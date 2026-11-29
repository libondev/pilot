/**
 * A path the way `MentionFile.path` and the ignore rules spell it: forward slashes, with no other
 * change. A UNC prefix stays `//server/share`; collapsing repeated separators would eat it.
 */
export const toPosixPath = (value: string) => value.replace(/\\/g, '/')
