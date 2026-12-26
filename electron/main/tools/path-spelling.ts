import type { WorkspaceLocation } from '../../../shared/workspace/connections.js'
import type { WorkspaceBackend } from '../workspace/types.js'
import type { ResolvedPath } from './paths.js'
import { existsSync } from 'node:fs'
import { isLocalConnectionId } from '../../../shared/workspace/connections.js'

const unicodeSpaces = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g
const narrowNoBreakSpace = '\u202F'

const variants = (value: string): string[] => {
  const decomposed = value.normalize('NFD')

  return [
    value,
    value.replace(/ (AM|PM)\./gi, `${narrowNoBreakSpace}$1.`),
    decomposed,
    value.replace(/'/g, '\u2019'),
    decomposed.replace(/'/g, '\u2019'),
  ]
}

const forms = (value: string): string[] => [
  ...variants(value),
  ...variants(value.replace(unicodeSpaces, ' ')),
]

const urlForms = (href: string): string[] | undefined => {
  let url: URL
  let names: string[][]

  try {
    url = new URL(href)
    names = url.pathname.split('/').map((segment) => forms(decodeURIComponent(segment)))
  } catch {
    return undefined
  }

  const changed: string[] = []

  for (let form = 1; form < names[0].length; form += 1) {
    if (names.every((name) => name[form] === name[0])) {
      continue
    }

    const varied = new URL(url)
    varied.pathname = names
      .map((name) => encodeURIComponent(name[form]).replace(/%3A/gi, ':'))
      .join('/')
    changed.push(varied.href)
  }

  return changed
}

/**
 * Candidate spellings in lookup order with `rawPath` always first: macOS screenshot U+202F, NFD
 * accents, curly apostrophes, and Unicode/plain space swaps.
 */
export const spellings = (rawPath: string): string[] => {
  const urls = rawPath.startsWith('file://') ? urlForms(rawPath) : undefined

  return [...new Set(urls === undefined ? forms(rawPath) : [rawPath, ...urls])]
}

export type ResolvedExistingPath = ResolvedPath & {
  /** Alternate spelling that matched on disk/remote, or null when the written path was used. */
  matchedSpelling: string | null
}

const locationKeyOf = (location: WorkspaceLocation) => `${location.connectionId}\0${location.path}`

const tryResolve = (
  spelling: string,
  resolvePath: (path: string) => ResolvedPath,
): ResolvedPath | null => {
  try {
    return resolvePath(spelling)
  } catch {
    return null
  }
}

/**
 * Resolves `rawPath` for read-oriented lookups (`read`, `edit`), falling back to alternate Unicode
 * spellings only when the exact written path does not exist. Every candidate passes `resolvePath`
 * so host-root boundaries are preserved.
 */
export const resolveExistingPath = async (
  rawPath: string,
  resolvePath: (path: string) => ResolvedPath,
  options?: {
    backend?: WorkspaceBackend | null
    allowedConnection?: (location: WorkspaceLocation) => boolean
  },
): Promise<ResolvedExistingPath> => {
  const written = resolvePath(rawPath)
  const isAllowed = options?.allowedConnection

  if (isAllowed && !isAllowed(written.location)) {
    return { ...written, matchedSpelling: null }
  }

  const [, ...others] = spellings(rawPath)

  if (others.length === 0) {
    return { ...written, matchedSpelling: null }
  }

  if (isLocalConnectionId(written.location.connectionId)) {
    if (existsSync(written.path)) {
      return { ...written, matchedSpelling: null }
    }

    const tried = new Set([locationKeyOf(written.location)])

    for (const spelling of others) {
      const candidate = tryResolve(spelling, resolvePath)

      if (!candidate || !isLocalConnectionId(candidate.location.connectionId)) {
        continue
      }

      if (isAllowed && !isAllowed(candidate.location)) {
        continue
      }

      const key = locationKeyOf(candidate.location)

      if (tried.has(key)) {
        continue
      }

      tried.add(key)

      if (existsSync(candidate.path)) {
        return { ...candidate, matchedSpelling: spelling }
      }
    }

    return { ...written, matchedSpelling: null }
  }

  const backend = options?.backend

  if (!backend) {
    return { ...written, matchedSpelling: null }
  }

  const candidates: { spelling: string; resolved: ResolvedPath }[] = [
    { spelling: rawPath, resolved: written },
  ]
  const seen = new Set([locationKeyOf(written.location)])

  for (const spelling of others) {
    const candidate = tryResolve(spelling, resolvePath)

    if (!candidate || candidate.location.connectionId !== written.location.connectionId) {
      continue
    }

    if (isAllowed && !isAllowed(candidate.location)) {
      continue
    }

    const key = locationKeyOf(candidate.location)

    if (seen.has(key)) {
      continue
    }

    seen.add(key)
    candidates.push({ spelling, resolved: candidate })
  }

  let probes

  try {
    probes = await backend.fs.probe(candidates.map((item) => item.resolved.location))
  } catch {
    return { ...written, matchedSpelling: null }
  }

  if (probes[0]?.exists === true) {
    return { ...written, matchedSpelling: null }
  }

  for (let index = 1; index < candidates.length; index += 1) {
    if (probes[index]?.exists === true) {
      return {
        ...candidates[index].resolved,
        matchedSpelling: candidates[index].spelling,
      }
    }
  }

  return { ...written, matchedSpelling: null }
}

export const formatPathNotes = (
  note: string | null,
  matchedSpelling: string | null,
): string | null => {
  const parts: string[] = []

  if (note) {
    parts.push(note)
  }

  if (matchedSpelling) {
    parts.push(`[Resolved path: ${matchedSpelling}]`)
  }

  return parts.length > 0 ? parts.join(' ') : null
}
