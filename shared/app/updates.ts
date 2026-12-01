/** Where the about page links to and the release feed the update check reads. */
export const pilotRepoUrl = 'https://github.com/libondev/pilot'
export const pilotReleasesFeedUrl = `${pilotRepoUrl}/releases.atom`

/** The newest published release, as the feed lists it. */
export type LatestRelease = { tag: string; url: string }

/** What one check against the latest GitHub release found. */
export type UpdateCheck =
  | { status: 'current'; version: string }
  | { status: 'newer'; version: string; url: string }
  /** The check could not complete; the reason is in the main process log. */
  | { status: 'failed' }

/** Numeric release segments, so `v0.0.10` sorts above `v0.0.9`; a prerelease suffix is ignored. */
const releaseParts = (version: string) =>
  version
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0)

export const isNewerVersion = (candidate: string, current: string): boolean => {
  const next = releaseParts(candidate)
  const now = releaseParts(current)

  for (let index = 0; index < Math.max(next.length, now.length); index += 1) {
    const difference = (next[index] ?? 0) - (now[index] ?? 0)

    if (difference !== 0) {
      return difference > 0
    }
  }

  return false
}

/**
 * The feed lists entries newest first, so the first one is the release to compare against. Its `href`
 * is the release page itself, which is also what the about page offers to open.
 */
export const latestReleaseOf = (feed: string): LatestRelease | undefined => {
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(feed)?.[1]
  const href = entry
    ? /href="(https:\/\/github\.com\/[^"]+\/releases\/tag\/[^"]+)"/.exec(entry)?.[1]
    : undefined

  if (!href) {
    return undefined
  }

  const url = href.replace(/&amp;/g, '&')
  const segment = new URL(url).pathname.split('/').pop()
  const tag = segment ? decodeURIComponent(segment).replace(/^v/i, '') : ''

  return tag ? { tag, url } : undefined
}
