/**
 * A path the way `MentionFile.path` and the ignore rules spell it: forward slashes, with no other
 * change. A UNC prefix stays `//server/share`; collapsing repeated separators would eat it.
 */
export const toPosixPath = (value: string) => value.replace(/\\/g, '/')

/** A key for comparing two spellings of one path: separators and case do not matter. */
export const pathKeyOf = (value: string) => toPosixPath(value).toLowerCase()

/** How many segments a path names, ignoring a leading, trailing or repeated separator. */
export const pathDepthOf = (value: string) => toPosixPath(value).split('/').filter(Boolean).length
