import type { SkillSourceRef } from '../../shared/settings/skill-source.js'
import type {
  RemoteSkillCatalog,
  RemoteSkillInfo,
  SkillInstallRequest,
  SkillInstallResult,
} from '../../shared/settings/skills.js'
import type { LockTarget } from './skill-lock.js'
import type { Dirent } from 'node:fs'
import { parseFrontmatter } from '@earendil-works/pi-coding-agent'
import { session } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord } from '../../shared/core/guards.js'
import { narrowSkills, parseSkillSource } from '../../shared/settings/skill-source.js'
import { SKIP_DIRS } from './file-walk.js'
import { recordGlobalInstall, recordProjectInstall } from './skill-lock.js'

/**
 * Downloading a skill from GitHub or skills.sh.
 *
 * A repository is fetched once as its own tarball — one request, no API quota, no git binary — and
 * unpacked into the temp folder, where the skills are the folders holding a `SKILL.md`. The preview
 * and the install share that unpacked copy, so pressing "install" after looking at the list writes
 * what was looked at rather than whatever the branch holds by then.
 *
 * Chromium's stack is what makes a system proxy and the OS certificate store work here; a plain Node
 * fetch would ignore both, which is exactly the setup that needs them.
 */

const requestTimeoutMs = 60_000
const maxArchiveBytes = 32 * 1024 * 1024
const maxExtractedBytes = 256 * 1024 * 1024
const blockSize = 512
const skillFileName = 'skill.md'
const maxScanDepth = 6
const maxCountedFiles = 500
const maxPrepared = 4
const descriptionLimit = 200

const userAgent = 'Pilot/0.0.1 (+https://github.com/libondev/pilot)'

let downloadSession: ReturnType<typeof session.fromPartition> | undefined

const netSession = () => {
  if (!downloadSession) {
    downloadSession = session.fromPartition('skill-download', { cache: false })
    downloadSession.setUserAgent(userAgent, 'en-US,en;q=0.9')
  }

  return downloadSession
}

const fetchOf = async (url: string, accept: string) => {
  try {
    return await netSession().fetch(url, {
      headers: { accept },
      signal: AbortSignal.timeout(requestTimeoutMs),
      redirect: 'follow',
    })
  } catch (error) {
    throw new AppError('skills.unreachable', { host: new URL(url).hostname }, { cause: error })
  }
}

/**
 * The body of a response. Reading it is where a connection that drops mid-download surfaces, which
 * on a weak network is the likely failure — it belongs in the same coded error as never connecting.
 */
const bodyOf = async (response: Response, url: string) => {
  try {
    return Buffer.from(await response.arrayBuffer())
  } catch (error) {
    throw new AppError('skills.unreachable', { host: new URL(url).hostname }, { cause: error })
  }
}

/** The repository's default branch, or undefined when the API is rate-limited or blocked. */
const defaultBranchOf = async (ref: SkillSourceRef) => {
  try {
    const response = await fetchOf(
      `https://api.github.com/repos/${ref.owner}/${ref.repo}`,
      'application/vnd.github+json',
    )

    if (!response.ok) {
      return undefined
    }

    const body: unknown = await response.json()

    const branch =
      isRecord(body) && typeof body.default_branch === 'string' ? body.default_branch.trim() : ''

    return branch || undefined
  } catch {
    // A rate-limited API only costs the branch name: the two usual defaults are tried next
    return undefined
  }
}

const tooLarge = () =>
  new AppError('skills.archiveTooLarge', { limit: Math.round(maxArchiveBytes / 1024 / 1024) })

const archiveOf = async (ref: SkillSourceRef) => {
  const repo = `${ref.owner}/${ref.repo}`
  const fallback = [await defaultBranchOf(ref), 'main', 'master'].filter((entry): entry is string =>
    Boolean(entry),
  )
  const candidates = ref.ref ? [ref.ref] : [...new Set(fallback)]

  for (const candidate of candidates) {
    const url = `https://codeload.github.com/${ref.owner}/${ref.repo}/tar.gz/${encodeURIComponent(candidate)}`
    const response = await fetchOf(url, 'application/octet-stream')

    if (response.status === 404) {
      continue
    }

    if (!response.ok) {
      throw new AppError('skills.downloadFailed', {
        host: 'codeload.github.com',
        status: response.status,
      })
    }

    if (Number(response.headers.get('content-length') ?? 0) > maxArchiveBytes) {
      throw tooLarge()
    }

    const buffer = await bodyOf(response, url)

    if (buffer.byteLength > maxArchiveBytes) {
      throw tooLarge()
    }

    return { buffer, ref: candidate }
  }

  throw new AppError('skills.repositoryMissing', { repo })
}

/** A NUL-terminated header field, read as UTF-8 because a path may hold more than ASCII. */
const fieldOf = (data: Buffer, start: number, length: number) => {
  const slice = data.subarray(start, start + length)
  const end = slice.indexOf(0)

  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8')
}

const sizeOf = (data: Buffer, start: number, length: number) => {
  const text = fieldOf(data, start, length).trim()

  return text ? Number.parseInt(text, 8) || 0 : 0
}

/** `path=` of a pax extended header, which is how a long name survives a 100-byte field. */
const paxPathOf = (text: string) => {
  for (const line of text.split('\n')) {
    const matched = /^\d+ path=(.*)$/.exec(line)

    if (matched) {
      return matched[1]
    }
  }

  return undefined
}

type ArchiveFile = { path: string; body: Buffer }

/** The regular files of a tar stream. Links, devices and directories carry nothing to write. */
const filesOf = (data: Buffer): ArchiveFile[] => {
  const files: ArchiveFile[] = []
  let offset = 0
  let pending: string | undefined

  while (offset + blockSize <= data.length) {
    const header = data.subarray(offset, offset + blockSize)
    offset += blockSize

    if (header.every((byte) => byte === 0)) {
      break
    }

    const size = sizeOf(header, 124, 12)
    const flag = String.fromCharCode(header.at(156) ?? 0)
    const prefix = fieldOf(header, 345, 155)
    const name =
      pending ?? (prefix ? `${prefix}/${fieldOf(header, 0, 100)}` : fieldOf(header, 0, 100))
    const body = data.subarray(offset, offset + size)

    pending = undefined
    offset += Math.ceil(size / blockSize) * blockSize

    if (flag === 'L') {
      pending = body
        .toString('utf8')
        .replace(/\0[\s\S]*$/, '')
        .trim()
    } else if (flag === 'x' || flag === 'X') {
      pending = paxPathOf(body.toString('utf8')) ?? undefined
    } else if (flag === '0' || flag === '\0') {
      files.push({ path: name, body })
    }
  }

  return files
}

/** The path under `root`, or undefined for an absolute one or one that climbs out of it. */
const withinRoot = (root: string, path: string) => {
  const target = resolve(root, path)
  const base = root.endsWith(sep) ? root : `${root}${sep}`

  return target.startsWith(base) ? target : undefined
}

/**
 * A GitHub tarball wraps everything in one `owner-repo-sha/` folder: that segment is dropped so the
 * repository's own layout is what the scan walks.
 */
const extract = (data: Buffer, root: string) => {
  const raw = gunzipSync(data, { maxOutputLength: maxExtractedBytes })
  const files = filesOf(raw)

  for (const file of files) {
    const path = file.path.replace(/\\/g, '/')
    const inside = path.slice(path.indexOf('/') + 1)

    if (!inside || inside === path) {
      continue
    }

    const target = withinRoot(root, inside)

    if (!target) {
      continue
    }

    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, file.body)
  }
}

const readText = (file: string) => {
  try {
    return readFileSync(file, 'utf-8')
  } catch {
    return ''
  }
}

/** The first sentence the body offers, for a SKILL.md whose frontmatter declares no description. */
const firstLineOf = (body: string) => {
  for (const line of body.split('\n')) {
    const text = line.trim()

    if (!text || text.startsWith('#') || text.startsWith('```')) {
      continue
    }

    return text.length > descriptionLimit ? `${text.slice(0, descriptionLimit)}…` : text
  }

  return ''
}

const metaOf = (text: string) => {
  try {
    const { frontmatter, body } = parseFrontmatter<Record<string, unknown>>(text)
    const name = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : ''
    const description =
      typeof frontmatter.description === 'string' ? frontmatter.description.trim() : ''

    return { name, description: description || firstLineOf(body) }
  } catch {
    // Broken frontmatter is not a reason to hide the skill: its folder name still identifies it
    return { name: '', description: firstLineOf(text) }
  }
}

const countFiles = (dir: string) => {
  let count = 0
  const queue = [dir]

  while (queue.length && count < maxCountedFiles) {
    const next = queue.pop()

    if (!next) {
      break
    }

    let entries: Dirent[]

    try {
      entries = readdirSync(next, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          queue.push(join(next, entry.name))
        }
      } else if (entry.isFile()) {
        count += 1
      }
    }
  }

  return count
}

type ScannedSkill = RemoteSkillInfo & {
  /** The folder the skill is copied from, and the name it takes where it is installed. */
  dir: string
  folder: string
  /** The folder's path inside the source, `/`-separated and empty at the repository root. */
  path: string
}

/**
 * The skills a checked-out repository holds: every folder with a `SKILL.md`, and none of their
 * subfolders — a skill owns its own tree, so a nested `SKILL.md` belongs to the outer one. A skill
 * at the repository's own root has no folder name of its own, so the repository's name stands in.
 */
const scanSkills = (root: string, fallbackFolder: string): ScannedSkill[] => {
  const found: ScannedSkill[] = []
  const queue: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]

  while (queue.length) {
    const next = queue.shift()

    if (!next) {
      break
    }

    let entries: Dirent[]

    try {
      entries = readdirSync(next.dir, { withFileTypes: true })
    } catch {
      continue
    }

    const marker = entries.find(
      (entry) => entry.isFile() && entry.name.toLowerCase() === skillFileName,
    )

    if (marker) {
      const text = readText(join(next.dir, marker.name))
      const meta = metaOf(text)
      const segments = relative(root, next.dir).split(sep).filter(Boolean)
      const folder = segments.at(-1) ?? fallbackFolder
      const path = segments.join('/')

      found.push({
        id: path || fallbackFolder,
        name: meta.name || folder,
        description: meta.description,
        files: countFiles(next.dir),
        dir: next.dir,
        folder,
        path,
      })

      continue
    }

    if (next.depth >= maxScanDepth) {
      continue
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) {
        continue
      }

      queue.push({ dir: join(next.dir, entry.name), depth: next.depth + 1 })
    }
  }

  return found
}

type Prepared = {
  key: string
  repo: string
  ref: string
  root: string
  skills: Map<string, ScannedSkill>
  at: number
}

const prepared = new Map<string, Prepared>()

const keyOf = (ref: SkillSourceRef) =>
  [ref.owner, ref.repo, ref.ref ?? '', ref.path ?? '', ref.skill ?? ''].join('|')

const forget = (key: string) => {
  const entry = prepared.get(key)

  if (entry) {
    prepared.delete(key)
    rmSync(entry.root, { recursive: true, force: true })
  }
}

const remember = (entry: Prepared) => {
  while (prepared.size >= maxPrepared) {
    const oldest = [...prepared.values()].sort((left, right) => left.at - right.at)[0]

    if (!oldest) {
      break
    }

    forget(oldest.key)
  }

  prepared.set(entry.key, entry)

  return entry
}

const prepare = async (ref: SkillSourceRef): Promise<Prepared> => {
  const key = keyOf(ref)
  const repo = `${ref.owner}/${ref.repo}`
  const archive = await archiveOf(ref)
  const root = join(tmpdir(), 'pilot-skills', randomUUID())

  try {
    mkdirSync(root, { recursive: true })
    extract(archive.buffer, root)
  } catch (error) {
    rmSync(root, { recursive: true, force: true })

    throw error instanceof AppError
      ? error
      : new AppError('skills.archiveUnreadable', undefined, { cause: error })
  }

  const skills = new Map<string, ScannedSkill>()

  for (const skill of narrowSkills(scanSkills(root, ref.repo), ref)) {
    skills.set(skill.id, skill)
  }

  if (skills.size === 0) {
    rmSync(root, { recursive: true, force: true })

    throw new AppError('skills.noSkills', { repo })
  }

  return remember({ key, repo, ref: archive.ref, root, skills, at: Date.now() })
}

/** A preview that was never installed leaves its unpacked copy behind: removed once, at startup. */
export const cleanupSkillDownloads = () => {
  rmSync(join(tmpdir(), 'pilot-skills'), { recursive: true, force: true })
}

const preparedFor = async (ref: SkillSourceRef) => {
  const key = keyOf(ref)
  const cached = prepared.get(key)

  if (cached) {
    cached.at = Date.now()

    return cached
  }

  return prepare(ref)
}

/** What a source offers, as the dialog lists it: one row per skill, nothing written yet. */
export const remoteSkillCatalog = async (source: unknown): Promise<RemoteSkillCatalog> => {
  const ref = parseSkillSource(typeof source === 'string' ? source : '')
  const entry = await preparedFor(ref)

  return {
    repo: entry.repo,
    ref: entry.ref,
    skills: [...entry.skills.values()].map(
      ({ dir: _dir, folder: _folder, path: _path, ...info }) => info,
    ),
  }
}

const isScope = (value: unknown): value is SkillInstallRequest['scope'] =>
  value === 'global' || value === 'workspace'

/**
 * The request, checked field by field: everything here names a file to write, so a payload the
 * dialog did not build is refused rather than trusted.
 */
const installRequestOf = (value: unknown): SkillInstallRequest => {
  if (!isRecord(value)) {
    throw new AppError('skills.requestInvalid')
  }

  const source = typeof value.source === 'string' ? value.source.trim() : ''
  const ids = Array.isArray(value.ids)
    ? value.ids.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))
    : []
  const scope = isScope(value.scope) ? value.scope : 'global'
  const root = typeof value.root === 'string' ? value.root.trim() : ''

  if (!source || !ids.length) {
    throw new AppError('skills.requestInvalid')
  }

  if (scope === 'workspace' && !root) {
    throw new AppError('skills.workspaceMissing')
  }

  return { source, ids, scope, ...(scope === 'workspace' ? { root } : {}) }
}

/**
 * `~/.agents/skills`, or one workspace's own `.agents/skills` — and the workspace root itself, which
 * is where its lock file belongs.
 */
const installBase = (request: SkillInstallRequest) => {
  if (request.scope === 'global') {
    return { base: join(homedir(), '.agents', 'skills'), root: undefined }
  }

  const root = canonicalPath(request.root ?? '')

  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new AppError('skills.workspaceMissing')
  }

  return { base: join(root, '.agents', 'skills'), root }
}

/**
 * The GitHub tree sha of every folder at `branch`, which is what the global lock records so that
 * `skills update` can tell an unchanged skill from an edited one. One request for the whole
 * repository; without it the entries carry an empty hash, exactly as the CLI writes for a source it
 * cannot hash.
 */
const treeHashesOf = async (ref: SkillSourceRef, branch: string) => {
  const hashes = new Map<string, string>()

  try {
    const response = await fetchOf(
      `https://api.github.com/repos/${ref.owner}/${ref.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
      'application/vnd.github+json',
    )

    if (!response.ok) {
      return hashes
    }

    const body: unknown = await response.json()

    if (!isRecord(body)) {
      return hashes
    }

    // The repository's own root has no entry in its own listing
    if (typeof body.sha === 'string') {
      hashes.set('', body.sha)
    }

    for (const entry of Array.isArray(body.tree) ? body.tree : []) {
      if (
        isRecord(entry) &&
        entry.type === 'tree' &&
        typeof entry.path === 'string' &&
        typeof entry.sha === 'string'
      ) {
        hashes.set(entry.path, entry.sha)
      }
    }
  } catch {
    // The hash only feeds the CLI's update check: a skill installs the same without it
  }

  return hashes
}

/**
 * Writes the chosen skills where every reader finds them. Each one is copied beside its destination
 * first and then renamed into place, so a half-copied skill never appears in a list.
 */
export const installRemoteSkills = async (request: unknown): Promise<SkillInstallResult[]> => {
  const parsed = installRequestOf(request)
  const ref = parseSkillSource(parsed.source)
  const entry = await preparedFor(ref)
  const { base, root } = installBase(parsed)
  const hashes = root ? undefined : await treeHashesOf(ref, entry.ref)

  mkdirSync(base, { recursive: true })

  const results: SkillInstallResult[] = []

  for (const id of parsed.ids) {
    const skill = entry.skills.get(id)

    if (!skill) {
      continue
    }

    const target = join(base, skill.folder)
    const staging = join(base, `.${skill.folder}.installing`)
    const replaced = existsSync(target)

    try {
      rmSync(staging, { recursive: true, force: true })
      cpSync(skill.dir, staging, { recursive: true })
      rmSync(target, { recursive: true, force: true })
      renameSync(staging, target)
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })

      throw new AppError('skills.installFailed', { name: skill.name }, { cause: error })
    }

    const locked: LockTarget = {
      name: skill.name,
      folder: skill.path,
      repo: entry.repo,
      ...(ref.ref ? { ref: ref.ref } : {}),
      dir: target,
    }

    if (root) {
      recordProjectInstall(root, locked)
    } else {
      recordGlobalInstall({ ...locked, folderHash: hashes?.get(skill.path) })
    }

    results.push({ name: skill.name, path: target, replaced })
  }

  forget(entry.key)

  return results
}
