import { AppError } from '../core/app-error.js'

/**
 * A download source resolved to a GitHub repository — plus, when the text names them, a folder or a
 * single skill inside it. Nothing here touches the network: the shape is decided from the text alone,
 * so the dialog can reject a typo before a byte is fetched.
 *
 * Four spellings read as the same thing:
 *
 * - `owner/repo` and `github.com/owner/repo`
 * - `https://github.com/owner/repo/tree/<ref>/<path>`
 * - `https://skills.sh/owner/repo` — the repository
 * - `https://skills.sh/owner/repo/skill` — and the one skill its page names
 */
export type SkillSourceRef = {
  owner: string
  repo: string
  /** A folder of the repository, from a `/tree/<ref>/<path>` URL or a bare `owner/repo/path`. */
  path?: string
  /** The skill a skills.sh page names, matched against the folder's name or the frontmatter's. */
  skill?: string
  /** The branch, tag or commit the URL named; the repository's default branch otherwise. */
  ref?: string
}

const segmentName = /^[A-Za-z0-9._-]+$/
const sourceHost = /^(?:www\.)?(?:github\.com|skills\.sh)$/i

// The site's own pages, which would otherwise read as an owner and a repository
const reserved = new Set([
  'about',
  'agents',
  'audits',
  'contact',
  'docs',
  'hot',
  'official',
  'p',
  'packs',
  'privacy',
  'terms',
  'topics',
  'trending',
])

const invalid = (detail: string) => new AppError('skills.sourceInvalid', undefined, { detail })

const check = (value: string, detail: string) => {
  if (!segmentName.test(value) || value === '.' || value === '..') {
    throw invalid(detail)
  }

  return value
}

const repositoryOf = (owner: string, repo: string) => {
  const name = repo.replace(/\.git$/i, '')

  if (!owner || !name) {
    throw invalid(`incomplete repository: ${owner}/${repo}`)
  }

  return {
    owner: check(owner, `bad owner: ${owner}`),
    repo: check(name, `bad repository: ${repo}`),
  }
}

const pathOf = (parts: readonly string[]) => {
  const segments = parts.filter(Boolean)

  if (!segments.length) {
    return undefined
  }

  for (const segment of segments) {
    if (segment === '.' || segment === '..' || segment.includes('\\')) {
      throw invalid(`bad path: ${segment}`)
    }
  }

  return segments.join('/')
}

const fromGithub = (parts: readonly string[]): SkillSourceRef => {
  const [owner = '', repo = '', page, ...rest] = parts
  const base = repositoryOf(owner, repo)

  if (!page) {
    return base
  }

  if (page !== 'tree' && page !== 'blob') {
    throw invalid(`not a repository page: ${page}`)
  }

  // A branch name may hold slashes, which a URL cannot tell apart from the path: the first segment
  // is the ref, the rest is the folder. That covers `main`, a tag, and every skills.sh link.
  const [ref = '', ...inside] = rest
  // A `blob` URL names a file, so its own segment is not part of the folder
  const path = pathOf(page === 'blob' && inside.length > 1 ? inside.slice(0, -1) : inside)

  return {
    ...base,
    ...(ref ? { ref: check(ref, `bad ref: ${ref}`) } : {}),
    ...(path ? { path } : {}),
  }
}

const fromSkills = (parts: readonly string[]): SkillSourceRef => {
  const [first = '', second = '', third] = parts

  if (first === 'p') {
    throw new AppError('skills.packUnsupported', undefined, { detail: parts.join('/') })
  }

  if (reserved.has(first.toLowerCase())) {
    throw invalid(`a site page, not a repository: ${first}`)
  }

  if (parts.length < 2 || parts.length > 3) {
    throw invalid(`not a skill page: ${parts.join('/')}`)
  }

  const base = repositoryOf(first, second)

  return third ? { ...base, skill: check(third, `bad skill name: ${third}`) } : base
}

const hostOf = (parts: readonly string[], host: string): SkillSourceRef =>
  /skills\.sh$/i.test(host) ? fromSkills(parts) : fromGithub(parts)

const decode = (value: string) => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * The repository a source names. Throws a coded `AppError` for text that names nothing a download
 * could start from, so the dialog shows a sentence instead of a failed request.
 */
export const parseSkillSource = (value: string): SkillSourceRef => {
  const text = value.trim()

  if (!text) {
    throw invalid('empty source')
  }

  // `github.com/owner/repo` reads as a shorthand whose first segment happens to be a host
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const [first = '', ...rest] = text.split('/').filter(Boolean)

    if (sourceHost.test(first)) {
      return hostOf(rest.map(decode), first)
    }

    const [owner = '', repo = '', ...inside] = text.split('/').filter(Boolean)
    const base = repositoryOf(owner, repo)
    const path = pathOf(inside)

    return { ...base, ...(path ? { path } : {}) }
  }

  let url: URL

  try {
    url = new URL(text)
  } catch {
    throw invalid(`not a URL: ${text}`)
  }

  if (!sourceHost.test(url.hostname)) {
    throw invalid(`unsupported host: ${url.hostname}`)
  }

  return hostOf(url.pathname.split('/').filter(Boolean).map(decode), url.hostname)
}

/**
 * The skills a source asked for, out of everything its repository holds. A folder is tried first,
 * then a skill name, and a source that names neither keeps the whole list — a repository of ten
 * skills is a menu, not an error.
 */
export const narrowSkills = <T extends { id: string; name: string }>(
  skills: readonly T[],
  ref: SkillSourceRef,
): T[] => {
  if (ref.path) {
    const inside = skills.filter(
      (skill) => skill.id === ref.path || skill.id.startsWith(`${ref.path}/`),
    )

    if (inside.length) {
      return inside
    }
  }

  const wanted = ref.skill ?? ref.path?.split('/').pop()

  if (wanted) {
    const named = skills.filter(
      (skill) => skill.name === wanted || skill.id.split('/').pop() === wanted,
    )

    if (named.length) {
      return named
    }
  }

  return [...skills]
}
