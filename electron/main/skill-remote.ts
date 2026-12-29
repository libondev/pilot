import type {
  RemoteSkillCatalog,
  RemoteSkillInfo,
  SkillInstallRequest,
} from '../../shared/settings/skills.js'
import type { ConnectionId } from '../../shared/workspace/connections.js'
import type { SkillsConfig, SkillSource } from 'skills'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { mapWithConcurrency } from '../../shared/core/concurrency.js'
import { isRecord, messageOf } from '../../shared/core/guards.js'
import { isLocalConnectionId } from '../../shared/workspace/connections.js'
import { logWarn } from './log.js'
import { invalidatePromptInputs } from './prompt-invalidation.js'
import { globalSkillsDir } from './skill-roots.js'
import { isMissingFsError, normalizeLocationPath } from './workspace/locations.js'
import { workspaceBackend } from './workspace/registry.js'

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
    ? value.roots.flatMap((root) => {
        if (
          !isRecord(root) ||
          typeof root.connectionId !== 'string' ||
          !root.connectionId ||
          typeof root.path !== 'string' ||
          !root.path.trim()
        ) {
          return []
        }

        return [{ connectionId: root.connectionId, path: root.path.trim() }]
      })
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

const globalAgentId = (sdk: SkillsSdk) => {
  const agent = sdk.getSupportedAgents().find((entry) => entry.id === 'pi')

  if (agent?.globalSkillsDir !== globalSkillsDir()) {
    throw new AppError('skills.globalDirUnsupported')
  }

  return agent.id
}

type LocalInstallTarget = {
  kind: 'local'
  cwd: string
  scope: 'global' | 'project'
  agents: string[]
  dir: string
}

type RemoteInstallTarget = {
  kind: 'remote'
  connectionId: ConnectionId
  root: string
  dir: string
}

type InstallTarget = LocalInstallTarget | RemoteInstallTarget

const targetsOf = async (
  request: SkillInstallRequest,
  sdk: SkillsSdk,
): Promise<InstallTarget[]> => {
  if (request.scope === 'global') {
    return [
      {
        kind: 'local',
        cwd: homedir(),
        scope: 'global',
        agents: [globalAgentId(sdk)],
        dir: globalSkillsDir(),
      },
    ]
  }

  const targets: InstallTarget[] = []
  const seen = new Set<string>()

  for (const location of request.roots ?? []) {
    if (isLocalConnectionId(location.connectionId)) {
      const cwd = canonicalPath(location.path)
      const key = `local\0${cwd}`

      if (seen.has(key) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
        continue
      }

      seen.add(key)
      targets.push({
        kind: 'local',
        cwd,
        scope: 'project',
        agents: ['universal'],
        dir: join(cwd, '.agents', 'skills'),
      })
      continue
    }

    const root = normalizeLocationPath(location)
    const key = `${location.connectionId}\0${root}`

    if (seen.has(key)) {
      continue
    }

    let info

    try {
      info = await workspaceBackend(location.connectionId).fs.stat({
        connectionId: location.connectionId,
        path: root,
      })
    } catch (error) {
      if (isMissingFsError(error)) {
        continue
      }

      throw error
    }

    if (info.type !== 'dir') {
      continue
    }

    seen.add(key)
    targets.push({
      kind: 'remote',
      connectionId: location.connectionId,
      root,
      dir: posix.join(root, '.agents', 'skills'),
    })
  }

  if (!targets.length) {
    throw new AppError('skills.workspaceMissing')
  }

  return targets
}

const targetHasSkill = async (target: InstallTarget, name: string): Promise<boolean> => {
  if (target.kind === 'local') {
    return existsSync(join(target.dir, folderOf(name)))
  }

  return workspaceBackend(target.connectionId).fs.exists({
    connectionId: target.connectionId,
    path: posix.join(target.dir, folderOf(name)),
  })
}

const localSkillFiles = async (
  dir: string,
  base = '',
): Promise<{ path: string; mode: number }[]> => {
  const files: { path: string; mode: number }[] = []

  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    const relativePath = base ? `${base}/${entry.name}` : entry.name
    const stats = await stat(full)

    if (stats.isDirectory()) {
      files.push(...(await localSkillFiles(full, relativePath)))
    } else if (stats.isFile()) {
      files.push({ path: relativePath, mode: stats.mode & 0o777 })
    }
  }

  return files
}

const uploadSkillDir = async (
  connectionId: ConnectionId,
  sourceDir: string,
  targetDir: string,
): Promise<void> => {
  const backend = workspaceBackend(connectionId)
  const tempDir = posix.join(posix.dirname(targetDir), `.pilot-stage-${randomUUID()}`)
  const tempLocation = { connectionId, path: tempDir }

  try {
    await backend.fs.mkdir(tempLocation, { recursive: true })

    const files = await localSkillFiles(sourceDir)
    const destinations = files.map((file) => ({
      ...file,
      destination: posix.join(tempDir, file.path),
    }))
    const dirs = new Set(destinations.map((file) => posix.dirname(file.destination)))

    for (const dir of dirs) {
      await backend.fs.mkdir({ connectionId, path: dir }, { recursive: true })
    }

    const results = await mapWithConcurrency(destinations, 4, async (file) => {
      try {
        await backend.fs.writeFile(
          { connectionId, path: file.destination },
          await readFile(join(sourceDir, file.path)),
          { createMode: file.mode & 0o111 ? 0o755 : 0o644, preserveMode: false },
        )
        return { ok: true as const }
      } catch (error) {
        return { ok: false as const, error }
      }
    })
    const failure = results.find((result) => !result.ok)

    if (failure) {
      throw failure.error
    }

    const targetLocation = { connectionId, path: targetDir }

    if (await backend.fs.exists(targetLocation)) {
      await backend.fs.remove(targetLocation, { recursive: true })
    }

    await backend.fs.rename(tempLocation, targetLocation)
  } catch (error) {
    await backend.fs.remove(tempLocation, { recursive: true }).catch(() => undefined)
    throw error
  }
}

export const installRemoteSkills = async (request: unknown): Promise<void> => {
  const sdk = await loadSkillsSdk()
  const parsed = installRequestOf(request)
  const targets = await targetsOf(parsed, sdk)
  const { handle } = await preparedFor(parsed.source)

  try {
    const rows = catalogOf(handle)
    const names = parsed.ids
      .map((id) => rows.find((row) => row.id === id)?.name)
      .filter((name): name is string => name !== undefined)

    // Installing fewer than the dialog showed would report success for skills nobody picked
    if (names.length !== parsed.ids.length) {
      throw new AppError('skills.requestInvalid')
    }

    const selected = [...new Set(names)]
    const existing = (
      await mapWithConcurrency(selected, 4, async (name) => {
        for (const target of targets) {
          if (await targetHasSkill(target, name)) {
            return name
          }
        }

        return null
      })
    ).filter((name): name is string => name !== null)

    // The library deletes a skill folder before writing it, so replacing one takes a second click
    if (existing.length && parsed.overwrite !== true) {
      throw new AppError('skills.exists', { names: existing.join(', ') })
    }

    const written = new Map<string, number>()
    const failed = new Map<string, string>()
    const localTargets = targets.filter(
      (target): target is LocalInstallTarget => target.kind === 'local',
    )
    const remoteTargets = targets.filter(
      (target): target is RemoteInstallTarget => target.kind === 'remote',
    )
    const staging = remoteTargets.length ? mkdtempSync(join(tmpdir(), 'pilot-skills-')) : null

    try {
      if (staging) {
        const staged = await guarded(
          () =>
            sdk.installSkills(handle, {
              cwd: staging,
              scope: 'project',
              skills: selected,
              agents: ['universal'],
              config,
              onWarning: (warning) =>
                logWarn('skills', warning.message, { source: parsed.source, cwd: staging }),
            }),
          parsed.source,
        )

        for (const failure of staged.failed) {
          failed.set(failure.skill, failure.code)
        }
      }

      for (const target of localTargets) {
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

      for (const target of remoteTargets) {
        for (const name of selected) {
          if (failed.has(name)) {
            continue
          }

          const sourceDir = join(staging!, '.agents', 'skills', folderOf(name))

          if (!existsSync(sourceDir)) {
            failed.set(name, 'SKILLS_INSTALL_FAILED')
            continue
          }

          try {
            await uploadSkillDir(
              target.connectionId,
              sourceDir,
              posix.join(target.dir, folderOf(name)),
            )
            written.set(name, (written.get(name) ?? 0) + 1)
          } catch (error) {
            logWarn('skills', `failed to install ${name} into ${target.root}`, {
              source: parsed.source,
              error: messageOf(error),
            })
            failed.set(name, 'SKILLS_INSTALL_FAILED')
          }
        }
      }

      invalidatePromptInputs()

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
      if (staging) {
        rmSync(staging, { recursive: true, force: true })
      }
    }
  } finally {
    await forget(parsed.source)
  }
}
