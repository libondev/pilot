import type { Agent } from '../../shared/agents/profile.js'
import type { NamedRoot } from '../../shared/chat/workspace-labels.js'
import type { SkillRow } from '../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import type { ConnectionId } from '../../shared/workspace/connections.js'
import type { ResolvedSkill, SkillSource } from './skill-sources.js'
import { ipcMain, shell } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { sep } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { AppError } from '../../shared/core/app-error.js'
import { isRecord } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { parseSettingsWorkspaces } from '../../shared/settings/workspaces.js'
import { isLocalConnectionId, localConnectionId } from '../../shared/workspace/connections.js'
import { builtinSkillsDir } from './builtin-assets.js'
import { pickSkillFolders } from './dialogs.js'
import { enabledPathSources } from './path-sources.js'
import { invalidatePromptInputs, onPromptInputsInvalidated } from './prompt-invalidation.js'
import { skillMessageOf } from './skill-file.js'
import { installRemoteSkills, remoteSkillCatalog } from './skill-remote.js'
import { globalSkillsDir } from './skill-roots.js'
import { isSkillFolder, resolvedSkillsAsync, skillTrashTarget } from './skill-sources.js'
import { sourceChain, workspaceSources } from './source-chain.js'
import {
  dirnameLocationPath,
  isMissingFsError,
  joinLocationPath,
  locationOfPathInContainers,
  normalizeConnectionPath,
  normalizeLocationPath,
  probeGateSignature,
  readLocationText,
} from './workspace/locations.js'
import { workspaceBackend } from './workspace/registry.js'

/**
 * Every folder skills come from, nearest first: each workspace's own, the user's, the skills the user
 * added, the build's. One name resolves to one file here, which is what the model's catalog and
 * `/name` both read.
 */
const skillSources = (
  locals: readonly {
    path: string
    connectionId?: ConnectionId
    workspace?: { id: string; name: string }
  }[],
) =>
  sourceChain({
    winner: 'first',
    local: locals,
    globalDir: globalSkillsDir(),
    builtinDir: builtinSkillsDir(),
    imported: enabledPathSources(settingsKeys.skills.files),
  }).map((source): SkillSource => ({
    path: source.path,
    ...(source.connectionId ? { connectionId: source.connectionId } : {}),
    ...(source.workspace ? { workspace: source.workspace } : {}),
    ...(source.layer === 'imported' ? { added: true } : {}),
  }))

/** The skills the build ships sit inside the app bundle: listed, but never rewritten. */
const readonlySkill = (path: string) => {
  const builtin = canonicalPath(builtinSkillsDir())

  return path === builtin || path.startsWith(`${builtin}${sep}`)
}

const skillDescriptionLimit = 160

const escapeXml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

// The body is what the read tool loads; a long description costs more than the body would
const skillSummary = (description: string) => {
  const text = description.trim().replace(/\s+/g, ' ')
  const chars = Array.from(text)

  return chars.length > skillDescriptionLimit
    ? `${chars.slice(0, skillDescriptionLimit).join('')}…`
    : text
}

const skillsPrompt = (skills: readonly { name: string; description: string; path: string }[]) =>
  [
    "Use the read tool to load a skill's file when the task matches its description.",
    'When a skill file references a relative path, resolve it against the skill directory (parent of SKILL.md / dirname of the path) and use that absolute path in tool commands.',
    '',
    '<available_skills>',
    ...skills.flatMap((skill) => [
      '<skill>',
      `<name>${escapeXml(skill.name)}</name>`,
      `<description>${escapeXml(skillSummary(skill.description))}</description>`,
      `<location>${escapeXml(skill.path)}</location>`,
      '</skill>',
    ]),
    '</available_skills>',
  ].join('\n')

export type SkillsSnapshot = { text: string; version: string }

const digestOf = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16)

const skillListOf = (rows: readonly ResolvedSkill[], chosen: ReadonlySet<string> | null) =>
  rows.filter(
    (skill) =>
      skill.shadowedBy === undefined &&
      !skill.disableModelInvocation &&
      (!chosen || chosen.has(skill.name)),
  )

const skillVersionOf = (list: readonly { name: string; description: string; path: string }[]) =>
  digestOf(
    JSON.stringify(list.map((skill) => [skill.name, skillSummary(skill.description), skill.path])),
  )

/** Source directories plus every skill file and the folders between it and its source. */
const skillGatePathsOf = (
  sources: readonly SkillSource[],
  rows: readonly ResolvedSkill[],
): Map<ConnectionId, Set<string>> => {
  const byConnection = new Map<ConnectionId, Set<string>>()
  const add = (connectionId: ConnectionId, path: string) => {
    let paths = byConnection.get(connectionId)

    if (!paths) {
      paths = new Set()
      byConnection.set(connectionId, paths)
    }

    paths.add(path)
  }

  for (const source of sources) {
    const connectionId = source.connectionId ?? localConnectionId
    add(connectionId, normalizeConnectionPath(connectionId, source.path))
  }

  for (const row of rows) {
    const connectionId = row.connectionId ?? localConnectionId
    add(connectionId, row.path)

    let current = row.folder

    for (;;) {
      add(connectionId, current)

      if (current === row.root) {
        break
      }

      const parent = dirnameLocationPath(connectionId, current)

      if (parent === current) {
        break
      }

      current = parent
    }
  }

  return byConnection
}

type SkillsCacheEntry = {
  gate: string
  rows: ResolvedSkill[]
  snapshot: SkillsSnapshot
}

const skillsCache = new Map<string, SkillsCacheEntry>()
const listedSkillsCache = new Map<
  string,
  { gate: string; gatePaths: Map<ConnectionId, Set<string>>; rows: ResolvedSkill[] }
>()
const skillsCacheCap = 32

onPromptInputsInvalidated(() => {
  skillsCache.clear()
  listedSkillsCache.clear()
})

const skillsCacheKeyOf = (sources: readonly SkillSource[], chosen: ReadonlySet<string> | null) =>
  JSON.stringify([
    sources.map((source) => [
      source.connectionId ?? '',
      source.path,
      source.workspace?.id ?? '',
      source.added === true,
    ]),
    chosen ? [...chosen].sort() : null,
  ])

/**
 * The skills block and a version of the list it renders. Cached by the gate of every source directory
 * and skill file: an unchanged turn pays one probe and reads no skill file. Scoped on purpose: that
 * workspace's own `.agents/skills` plus the ones every workspace reads, never another workspace's.
 * Manual-only skills stay out: `/name` calls one directly, without the model choosing it.
 */
export const skillsSnapshot = async (
  roots: readonly NamedRoot[],
  agent?: Agent | null,
): Promise<SkillsSnapshot> => {
  const sources = skillSources(
    roots.map((root) => ({
      path: joinLocationPath(root.connectionId, root.path, '.agents', 'skills'),
      connectionId: root.connectionId,
    })),
  )
  const chosen = agent?.profile.skillScope === 'isolated' ? new Set(agent.profile.skillNames) : null
  const key = skillsCacheKeyOf(sources, chosen)
  const cached = skillsCache.get(key)

  if (
    cached &&
    (await probeGateSignature(skillGatePathsOf(sources, cached.rows))) === cached.gate
  ) {
    return cached.snapshot
  }

  const rows = await resolvedSkillsAsync([sources])
  const list = skillListOf(rows, chosen)
  const snapshot: SkillsSnapshot = {
    text: list.length ? skillsPrompt(list) : '',
    version: skillVersionOf(list),
  }

  if (skillsCache.size >= skillsCacheCap) {
    skillsCache.clear()
  }

  skillsCache.set(key, {
    gate: await probeGateSignature(skillGatePathsOf(sources, rows)),
    rows,
    snapshot,
  })

  return snapshot
}

// Each workspace resolves its own chain: its folders, then the ones every workspace reads. A name in
// one workspace never hides another workspace's copy, only a farther folder in the same chain.
const listedSkills = async (workspaces: readonly SettingsWorkspace[]) => {
  const contexts = workspaces.length
    ? workspaces.map((workspace) =>
        skillSources(
          workspaceSources([workspace], (root) =>
            joinLocationPath(root.connectionId, root.path, '.agents', 'skills'),
          ),
        ),
      )
    : [skillSources([])]
  const key = JSON.stringify(
    contexts.map((sources) =>
      sources.map((source) => [
        source.connectionId ?? '',
        source.path,
        source.workspace?.id ?? '',
        source.added === true,
      ]),
    ),
  )
  const cached = listedSkillsCache.get(key)

  if (cached && (await probeGateSignature(cached.gatePaths)) === cached.gate) {
    return cached.rows
  }

  const rows = await resolvedSkillsAsync(contexts)
  const gatePaths = skillGatePathsOf(contexts.flat(), rows)

  if (listedSkillsCache.size >= skillsCacheCap) {
    listedSkillsCache.clear()
  }

  listedSkillsCache.set(key, {
    gate: await probeGateSignature(gatePaths),
    gatePaths,
    rows,
  })

  return rows
}

/**
 * Every skill those workspaces offer, one row each: a name a nearer folder in the same workspace
 * claims stays listed but carries `shadowedBy`, so the page can say which file `/name` really reads.
 * Read on request only, so no directory is walked before it is needed.
 */
const skillRows = async (workspaces: readonly SettingsWorkspace[]): Promise<SkillRow[]> =>
  (await listedSkills(workspaces)).map((skill) => ({
    name: skill.name,
    description: skill.description,
    path: skill.path,
    added: skill.added ? skill.root : null,
    disableModelInvocation: skill.disableModelInvocation,
    readonly: readonlySkill(skill.path),
    remote: !isLocalConnectionId(skill.connectionId ?? localConnectionId),
    // An unnamed workspace is the composer asking about the conversation it is in: no attribution
    workspace: skill.workspace?.id ? skill.workspace : null,
    ...(skill.shadowedBy === undefined ? {} : { shadowedBy: skill.shadowedBy }),
  }))

/** The frontmatter key `loadSkills` reads into `disableModelInvocation`. */
const MODEL_INVOCATION_KEY = 'disable-model-invocation'

const isModelInvocationKey = (line: string) => /^disable-model-invocation\s*:/.test(line)

/**
 * The same file with that one flag set: `true` writes the key, `false` drops it. Every other line,
 * comment and line ending of the user's file survives.
 */
const withModelInvocation = (content: string, discoverable: boolean): string => {
  const bom = content.startsWith('\uFEFF') ? '\uFEFF' : ''
  const text = bom ? content.slice(1) : content
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const fence = (line: string | undefined) => line?.trim() === '---'
  // The shape `parseFrontmatter` reads: a leading `---` closed by the next line that is one
  const end = fence(lines[0]) ? lines.findIndex((line, index) => index > 0 && fence(line)) : -1

  // Nothing to edit. A skill without frontmatter is never listed, so this only guards a stray path.
  if (end === -1) {
    return discoverable
      ? content
      : `${bom}---${eol}${MODEL_INVOCATION_KEY}: true${eol}---${eol}${eol}${text}`
  }

  const block = lines.slice(1, end)
  const at = block.findIndex(isModelInvocationKey)

  if (discoverable && at === -1) {
    return content
  }

  if (at === -1) {
    block.unshift(`${MODEL_INVOCATION_KEY}: true`)
  } else if (discoverable) {
    block.splice(at, 1)
  } else {
    block[at] = `${MODEL_INVOCATION_KEY}: true`
  }

  return `${bom}${[...lines.slice(0, 1), ...block, ...lines.slice(end)].join(eol)}`
}

/**
 * Writes the switch into the skill's own frontmatter rather than a settings file: the flag belongs to
 * the skill, so every reader of that file agrees on it.
 */
const setSkillDiscoverable = async (path: string, discoverable: boolean) => {
  const location = locationOfPathInContainers(path)
  const target = normalizeLocationPath(location)

  if (readonlySkill(target) || !target.toLowerCase().endsWith('.md')) {
    return
  }

  const content = await readLocationText(location, { maxBytes: 4 * 1024 * 1024 })

  if (content === null) {
    return
  }

  const next = withModelInvocation(content, discoverable)

  if (next !== content) {
    await workspaceBackend(location.connectionId).fs.writeFile(
      location,
      Buffer.from(next, 'utf8'),
      { preserveMode: true },
    )
    invalidatePromptInputs()
  }
}

/** The window names the skill, so the path is checked against the list rather than trusted. */
export const deleteSkill = async (workspaces: readonly SettingsWorkspace[], path: string) => {
  const target = normalizeLocationPath(locationOfPathInContainers(path))
  const skills = await listedSkills(workspaces)
  const skill = skills.find((row) => row.path === target) ?? skills.find((row) => row.path === path)

  if (!skill || readonlySkill(skill.path)) {
    throw new Error(`${path} is not a skill this app may delete.`)
  }

  const victim = skillTrashTarget(skill)
  const victimConnectionId = skill.connectionId ?? localConnectionId

  if (isLocalConnectionId(victimConnectionId)) {
    if (existsSync(victim)) {
      await shell.trashItem(victim)
    }

    invalidatePromptInputs()

    return
  }

  try {
    await workspaceBackend(victimConnectionId).fs.remove(
      { connectionId: victimConnectionId, path: victim },
      { recursive: true },
    )
    invalidatePromptInputs()
  } catch (error) {
    if (!isMissingFsError(error)) {
      throw error
    }
  }
}

const expandSkill = async (request: unknown) => {
  if (
    !isRecord(request) ||
    typeof request.name !== 'string' ||
    typeof request.path !== 'string' ||
    typeof request.args !== 'string'
  ) {
    throw new AppError('skills.requestInvalid')
  }

  const location = locationOfPathInContainers(request.path)
  const target = normalizeLocationPath(location)
  let text: string | null

  try {
    text = await readLocationText(location, { maxBytes: 4 * 1024 * 1024 })
  } catch (error) {
    throw new AppError('skills.unreadable', { name: request.name }, { cause: error })
  }

  if (text === null) {
    throw new AppError('skills.unreadable', { name: request.name })
  }

  const message = skillMessageOf(request.name, target, text, request.args)

  // A file with nothing below its frontmatter carries no instructions; sending it would say nothing
  if (!message) {
    throw new AppError('skills.empty', { name: request.name })
  }

  return { text: message }
}

export const registerSkills = () => {
  ipcMain.handle(
    ipcChannels.skills.discoverable,
    async (_event, path: unknown, discoverable: unknown) => {
      if (typeof path === 'string' && path && typeof discoverable === 'boolean') {
        await setSkillDiscoverable(path, discoverable)
      }
    },
  )
  // A skill is a folder holding SKILL.md; a folder of skills is refused rather than read, because it
  // would make that folder itself a second thing to maintain. Every picked folder is answered for.
  ipcMain.handle(ipcChannels.skills.pick, async () => {
    const picked = await pickSkillFolders()

    return {
      picked: picked.filter(isSkillFolder),
      refused: picked.filter((path) => !isSkillFolder(path)),
    }
  })
  ipcMain.handle(ipcChannels.skills.list, (_event, workspaces: unknown) =>
    skillRows(parseSettingsWorkspaces(workspaces)),
  )
  ipcMain.handle(ipcChannels.skills.delete, async (_event, path: unknown, workspaces: unknown) => {
    if (typeof path !== 'string' || !path) {
      throw new Error('A skill path is required.')
    }

    await deleteSkill(parseSettingsWorkspaces(workspaces), path)
  })
  ipcMain.handle(ipcChannels.skills.expand, (_event, request: unknown) => expandSkill(request))
  ipcMain.handle(ipcChannels.skills.preview, (_event, source: unknown) =>
    remoteSkillCatalog(source),
  )
  ipcMain.handle(ipcChannels.skills.install, (_event, request: unknown) =>
    installRemoteSkills(request),
  )
}
