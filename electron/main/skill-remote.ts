import type {
  RemoteSkillCatalog,
  RemoteSkillInfo,
  SkillInstallRequest,
} from '../../shared/settings/skills.js'
import type { SkillsConfig, SkillSource } from 'skills'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord } from '../../shared/core/guards.js'
import { isLocalConnectionId } from '../../shared/workspace/connections.js'
import { logWarn } from './log.js'
import { locationOfPathInContainers } from './workspace/locations.js'

type SkillsSdk = typeof import('skills')
let skillsSdkPromise: Promise<SkillsSdk> | undefined
let loadedSdk: SkillsSdk | undefined

/** Defers importing the `skills` SDK until remote skill preview/install is actually invoked. */
const loadSkillsSdk = (): Promise<SkillsSdk> => {
  skillsSdkPromise ??= import('skills').then((mod) => {
    loadedSdk = mod

    return mod
  })

  return skillsSdkPromise
}

// The preview and the install share one fetch; this layer only translates ids and errors.

const maxPrepared = 4

// The app does not maintain lock files, so an install must not leave one in the user's folder
const config: SkillsConfig = { mode: 'copy', lockfile: false, telemetry: false }

/** A fetched source, and how many SKILL.md files in it were skipped as invalid. */
type Prepared = { handle: SkillSource; skipped: number }

// Promises, not handles: a second preview of one source joins the fetch instead of cloning again
const prepared = new Map<string, Promise<Prepared>>()

const forget = async (key: string) => {
  const pending = prepared.get(key)

  if (!pending) {
    return
  }

  prepared.delete(key)
  await pending.then(
    ({ handle }) => handle.dispose().catch(() => undefined),
    () => undefined,
  )
}

const codeOf = (cause: unknown) => (loadedSdk?.diagnostics.is(cause) ? cause.code : '')

const failureOf = (cause: unknown, source: string): AppError => {
  if (cause instanceof AppError) {
    return cause
  }

  const code = codeOf(cause)
  const options = { cause }

  if (code === 'SKILLS_NO_VALID_SKILLS' || code === 'SKILLS_NO_MATCHING_SKILLS') {
    return new AppError('skills.noSkills', { source }, options)
  }

  if (/^SKILLS_(INSTALL_FAILED|LOCK_WRITE_FAILED|REMOVE_FAILED)$/.test(code)) {
    return new AppError('skills.installFailed', undefined, options)
  }

  if (code === 'SKILLS_GIT_SAML_SSO_BLOCKED') {
    return new AppError('skills.ssoBlocked', undefined, options)
  }

  // GitHub answers "Repository not found" for a missing repo and for a private one alike
  if (code === 'SKILLS_GIT_AUTH_FAILED') {
    return new AppError('skills.sourceInaccessible', undefined, options)
  }

  if (
    /^SKILLS_(LOCAL_PATH_NOT_FOUND|WELLKNOWN_INDEX_NOT_FOUND|WELLKNOWN_SCOPE_NOT_FOUND|DOWNLOAD_NOT_A_SKILL|UNSAFE_SUBPATH)$/.test(
      code,
    )
  ) {
    return new AppError('skills.sourceNotFound', undefined, options)
  }

  if (code === 'SKILLS_WELLKNOWN_INDEX_RATE_LIMITED') {
    return new AppError('skills.indexRateLimited', undefined, options)
  }

  if (code === 'SKILLS_SKILL_MD_NOT_COPYABLE') {
    return new AppError('skills.skillMdNotCopyable', undefined, options)
  }

  if (
    /^SKILLS_(INVALID|AMBIGUOUS|DUPLICATE|CONFLICTING|UNSAFE|NO_TARGET|AGENT_|GLOBAL_INSTALL|SKILL_CONTAINS)/.test(
      code,
    )
  ) {
    return new AppError('skills.selectionFailed', undefined, options)
  }

  return new AppError('skills.fetchFailed', undefined, options)
}

const guarded = async <T>(work: () => Promise<T>, source: string): Promise<T> => {
  try {
    return await work()
  } catch (cause) {
    throw failureOf(cause, source)
  }
}

/**
 * One row per name: `installSkills` selects by name, so a second folder declaring a name already
 * listed would either install the first one or fail the selection as ambiguous.
 */
const catalogOf = (handle: SkillSource): RemoteSkillInfo[] => {
  const names = new Set<string>()
  const rows: RemoteSkillInfo[] = []

  for (const skill of handle.skills) {
    const key = skill.name.toLowerCase()

    if (names.has(key)) {
      continue
    }

    names.add(key)
    rows.push({ ...skill, id: skill.path ?? skill.name })
  }

  return rows
}

// Mirrors the library's unexported `sanitizeName`, which names the folder an install writes into
const folderOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 255) || 'unnamed-skill'

const prepare = async (input: string): Promise<Prepared> => {
  const { resolveSource, diagnostics } = await loadSkillsSdk()
  let skipped = 0
  const handle = await guarded(
    () =>
      resolveSource(input, {
        cwd: homedir(),
        fullDepth: true,
        onWarning: (warning) => {
          logWarn('skills', warning.message, { source: input })

          if (diagnostics.SKILLS_SKILL_SKIPPED.is(warning)) {
            skipped += 1
          }
        },
      }),
    input,
  )

  return { handle, skipped }
}

/** One fetch per distinct input: the second caller joins the first and gets the same handle. */
const preparedFor = (input: string) => {
  const cached = prepared.get(input)

  if (cached) {
    prepared.delete(input)
    prepared.set(input, cached)

    return cached
  }

  const oldest = prepared.keys().next().value

  if (prepared.size >= maxPrepared && oldest !== undefined) {
    void forget(oldest)
  }

  const created = prepare(input)

  // A failed fetch is not a cache entry: the next attempt has to start over
  void created.catch(() => {
    if (prepared.get(input) === created) {
      prepared.delete(input)
    }
  })

  prepared.set(input, created)

  return created
}

/** What a source offers, as the dialog lists it: one row per skill, nothing written yet. */
export const remoteSkillCatalog = async (input: unknown): Promise<RemoteSkillCatalog> => {
  const source = typeof input === 'string' ? input.trim() : ''

  if (!source) {
    throw new AppError('skills.requestInvalid')
  }

  const { handle, skipped } = await preparedFor(source)

  return {
    source: handle.source,
    skipped,
    skills: catalogOf(handle),
  }
}

/** Sources own temp clones until disposed, including ones whose preview was never installed. */
export const disposeSkillSources = async () => {
  await Promise.all([...prepared.keys()].map((key) => forget(key)))
}

/**
 * The request, checked field by field: everything here names a file to write, so a payload the dialog
 * did not build is refused.
 */
const installRequestOf = (value: unknown): SkillInstallRequest => {
  if (!isRecord(value)) {
    throw new AppError('skills.requestInvalid')
  }

  const source = typeof value.source === 'string' ? value.source.trim() : ''
  const ids = Array.isArray(value.ids)
    ? value.ids.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))
    : []
  const scope = value.scope === 'workspace' || value.scope === 'global' ? value.scope : null
  const roots = Array.isArray(value.roots)
    ? value.roots
        .filter((root): root is string => typeof root === 'string' && Boolean(root.trim()))
        .map((root) => root.trim())
    : []

  if (!source || !ids.length || !scope) {
    throw new AppError('skills.requestInvalid')
  }

  return {
    source,
    ids,
    scope,
    ...(scope === 'workspace' ? { roots } : {}),
    ...(value.overwrite === true ? { overwrite: true } : {}),
  }
}

const globalSkillsDir = () => join(homedir(), '.agents', 'skills')

const globalAgentId = (sdk: SkillsSdk) => {
  const agent = sdk.getSupportedAgents().find((entry) => entry.id === 'pi')

  if (agent?.globalSkillsDir !== globalSkillsDir()) {
    throw new AppError('skills.globalDirUnsupported')
  }

  return agent.id
}

type InstallTarget = {
  cwd: string
  scope: 'global' | 'project'
  agents: string[]
  dir: string
}

const targetsOf = (request: SkillInstallRequest, sdk: SkillsSdk): InstallTarget[] => {
  if (request.scope === 'global') {
    return [
      { cwd: homedir(), scope: 'global', agents: [globalAgentId(sdk)], dir: globalSkillsDir() },
    ]
  }

  const targets: InstallTarget[] = []

  for (const path of request.roots ?? []) {
    if (!isLocalConnectionId(locationOfPathInContainers(path).connectionId)) {
      throw new AppError('skills.remoteUnsupported')
    }

    const cwd = canonicalPath(path)

    if (targets.some((target) => target.cwd === cwd)) {
      continue
    }

    // A root that is gone has nowhere to write; the others still get their copy
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      continue
    }

    targets.push({
      cwd,
      scope: 'project',
      agents: ['universal'],
      dir: join(cwd, '.agents', 'skills'),
    })
  }

  if (!targets.length) {
    throw new AppError('skills.workspaceMissing')
  }

  return targets
}

export const installRemoteSkills = async (request: unknown): Promise<void> => {
  const sdk = await loadSkillsSdk()
  const parsed = installRequestOf(request)
  const targets = targetsOf(parsed, sdk)
  const { handle } = await preparedFor(parsed.source)
  const rows = catalogOf(handle)
  const names = parsed.ids
    .map((id) => rows.find((row) => row.id === id)?.name)
    .filter((name): name is string => name !== undefined)

  // Installing fewer than the dialog showed would report success for skills nobody picked
  if (names.length !== parsed.ids.length) {
    throw new AppError('skills.requestInvalid')
  }

  const selected = [...new Set(names)]
  const existing = selected.filter((name) =>
    targets.some((target) => existsSync(join(target.dir, folderOf(name)))),
  )

  // The library deletes a skill folder before writing it, so replacing one takes a second click
  if (existing.length && parsed.overwrite !== true) {
    throw new AppError('skills.exists', { names: existing.join(', ') })
  }

  try {
    const written = new Map<string, number>()
    const failed = new Map<string, string>()

    for (const target of targets) {
      const result = await guarded(
        () =>
          sdk.installSkills(handle, {
            cwd: target.cwd,
            scope: target.scope,
            skills: selected,
            agents: target.agents,
            config,
            // A copy that skipped a link is a skill that will half work, and nothing else says so
            onWarning: (warning) =>
              logWarn('skills', warning.message, { source: parsed.source, cwd: target.cwd }),
          }),
        parsed.source,
      )

      for (const entry of result.installed) {
        written.set(entry.skill, (written.get(entry.skill) ?? 0) + 1)
      }

      for (const failure of result.failed) {
        failed.set(failure.skill, failure.code)
      }
    }

    const incomplete = selected.filter(
      (name) => written.get(name) !== targets.length || failed.has(name),
    )

    if (incomplete.length) {
      const linkOnly = incomplete.filter(
        (name) => !written.get(name) && failed.get(name) === 'SKILLS_SKILL_MD_NOT_COPYABLE',
      )

      if (linkOnly.length === incomplete.length) {
        throw new AppError('skills.skillMdNotCopyableNames', { names: linkOnly.join(', ') })
      }

      const done = selected.length - incomplete.length
      const failedNames = incomplete.join(', ')

      if ([...written.values()].some((count) => count > 0)) {
        throw new AppError('skills.installPartial', { done, names: failedNames })
      }

      throw new AppError('skills.installFailedNames', { names: failedNames })
    }
  } finally {
    await forget(parsed.source)
  }
}
