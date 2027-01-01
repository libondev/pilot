/**
 * A path the way `MentionFile.path` and the ignore rules spell it: forward slashes, with no other
 * change. A UNC prefix stays `//server/share`; collapsing repeated separators would eat it.
 */
export const toPosixPath = (value: string) => value.replace(/\\/g, '/')

/** The meaningful segments of a path, whichever separator family it uses. */
export const pathSegmentsOf = (value: string) => value.split(/[\\/]+/).filter(Boolean)

export const stripTrailingSeparators = (value: string) => value.replace(/[\\/]+$/, '')

/** A drive-letter path as Windows writes it: `C:\dir` or `C:/dir`. */
export const isDrivePath = (value: string) => /^[a-z]:[\\/]/i.test(value)

/** A UNC share as Windows spells it: `\\server\share`; a host cannot carry whitespace. */
export const isUncPath = (value: string) => /^\\\\[^\\/\s]+[\\/]/.test(value)

/** An absolute path on either platform: a drive, a UNC share, or a leading slash. */
export const isAbsolutePath = (value: string) =>
  isDrivePath(value) || isUncPath(value) || value.startsWith('/')

/**
 * A path as Git Bash writes it — `/e/dir/file`, or `/cygdrive/e/dir/file` — as Windows means it.
 * Only a one-letter first segment is a drive, so `/tmp` and `/usr` stay where they are.
 */
export const gitBashDrivePath = (value: string) => {
  const match = /^\/(?:cygdrive\/)?([a-zA-Z])(?=\/|$)/.exec(value)

  if (!match) {
    return null
  }

  const rest = value.slice(match[0].length).replaceAll('/', '\\')

  return `${match[1].toUpperCase()}:${rest || '\\'}`
}

/** How many segments a path names, ignoring a leading, trailing or repeated separator. */
export const pathDepthOf = (value: string) => pathSegmentsOf(value).length

/** Maps packaged `app.asar` paths to `app.asar.unpacked` for binaries, workers, and WASM assets. */
export const unpackedAsarPath = (filePath: string): string =>
  filePath.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')
