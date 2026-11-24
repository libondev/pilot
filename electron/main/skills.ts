import type { Agent } from '../../shared/agents/profile.js'
import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { SkillRow, SkillSourceInfo } from '../../shared/settings/skills.js'
import type { SettingsWorkspace } from '../../shared/settings/workspaces.js'
import { estimateTextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { loadSkills } from '@earendil-works/pi-coding-agent'
import { ipcMain, shell } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { messageOf } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { parseSettingsWorkspaces } from '../../shared/settings/workspaces.js'
import { builtinSkillsDir } from './builtin-assets.js'
import { pickMarkdownSources } from './dialogs.js'
import { enabledPathSources } from './path-sources.js'
import { installRemoteSkills, remoteSkillCatalog } from './skill-remote.js'
import { sourceChain } from './source-chain.js'

// Workspace folders first: `loadSkills` keeps the first skill of a name, so the nearer one wins; the
// app's own skills come last.
const workspaceSkillDirs = (rootPaths: readonly string[]) =>
  rootPaths.map((path) => join(path, '.agents', 'skills')).filter((dir) => existsSync(dir))

/** What every workspace reads from, whatever folders it holds: the user's own, then the build's. */
const globalSkillDirs = () =>
  [join(homedir(), '.agents', 'skills'), builtinSkillsDir()].filter((dir) => existsSync(dir))

const enabledSkillPaths = () => enabledPathSources(settingsKeys.skills.files)

const loadFor = (rootPaths: readonly string[], skillPaths: readonly string[]) =>
  loadSkills({
    cwd: rootPaths[0] ?? homedir(),
    agentDir: join(homedir(), '.agents'),
    skillPaths: [...skillPaths],
    includeDefaults: false,
  })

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

const skillsPrompt = (skills: readonly { name: string; description: string; filePath: string }[]) =>
  [
    'The following skills provide specialized instructions for specific tasks.',
    "Use the read tool to load a skill's file when the task matches its description.",
    'When a skill file references a relative path, resolve it against the skill directory (parent of SKILL.md / dirname of the path) and use that absolute path in tool commands.',
    '',
    '<available_skills>',
    ...skills.flatMap((skill) => [
      '<skill>',
      `<name>${escapeXml(skill.name)}</name>`,
      `<description>${escapeXml(skillSummary(skill.description))}</description>`,
      `<location>${escapeXml(skill.filePath)}</location>`,
      '</skill>',
    ]),
    '</available_skills>',
  ].join('\n')

/**
 * The system-prompt block, or an empty string when nothing holds a skill. Scoped on purpose: that
 * workspace's own `.agents/skills` plus the ones every workspace reads, never another workspace's.
 * Manual-only skills stay out: `/name` calls one directly, without the model choosing it.
 */
export const skillsHint = (roots: readonly NamedRoot[], agent?: Agent | null): string => {
  const rootPaths = roots.map((root) => root.path)
  const dirs = sourceChain({
    winner: 'first',
    local: rootPaths.map((path) => ({ path: join(path, '.agents', 'skills') })),
    globalDir: join(homedir(), '.agents', 'skills'),
    builtinDir: builtinSkillsDir(),
  })
    .map((source) => source.path)
    .filter((dir) => existsSync(dir))
  const { skills } = loadFor(rootPaths, [...dirs, ...enabledSkillPaths()])
  const chosen = agent?.profile.skillScope === 'only' ? new Set(agent.profile.skillNames) : null
  const list = skills.filter(
    (skill) => !skill.disableModelInvocation && (!chosen || chosen.has(skill.name)),
  )

  return list.length ? skillsPrompt(list) : ''
}

/**
 * How much of the prompt the block costs. A frozen prompt is replayed without rebuilding it, so the
 * estimate is taken again wherever it is split apart.
 */
export const estimateSkillsTokens = (roots: readonly NamedRoot[], agent?: Agent | null) => {
  try {
    return estimateTextTokens(skillsHint(roots, agent))
  } catch {
    return 0
  }
}

/**
 * Every skill those workspaces offer, one row each: the ones every workspace sees first, then each
 * workspace's own. Read on request only, so no directory is walked before it is needed.
 */
export const skillRows = (workspaces: readonly SettingsWorkspace[]): SkillRow[] => {
  const rows: SkillRow[] = []
  const seen = new Set<string>()

  const push = (
    skills: readonly {
      name: string
      description: string
      filePath: string
      disableModelInvocation: boolean
    }[],
    owner: SettingsWorkspace | null,
    auto: boolean,
  ) => {
    // An unnamed workspace is the composer asking about the conversation it is in: no attribution
    const workspace = owner?.id ? { id: owner.id, name: owner.name } : null

    for (const skill of skills) {
      const path = canonicalPath(skill.filePath)

      if (seen.has(path)) {
        continue
      }

      seen.add(path)
      rows.push({
        name: skill.name,
        description: skill.description,
        path,
        auto,
        workspace,
        disableModelInvocation: skill.disableModelInvocation,
        readonly: readonlySkill(path),
      })
    }
  }

  push(loadFor([], globalSkillDirs()).skills, null, true)

  for (const path of enabledSkillPaths()) {
    try {
      push(loadFor([], [path]).skills, null, false)
    } catch {
      // A broken source still shows its other rows; the source row itself carries the error
    }
  }

  for (const workspace of workspaces) {
    try {
      push(loadFor(workspace.roots, workspaceSkillDirs(workspace.roots)).skills, workspace, true)
    } catch {
      // A workspace whose folder is gone still lets the others through
    }
  }

  return rows
}

/** What the settings page shows per imported source: defaults must not leak into one row. */
const inspectSkillSources = (paths: readonly string[]): SkillSourceInfo[] =>
  paths.map((path) => {
    try {
      const { skills } = loadFor([], [path])

      return { path, names: skills.map((skill) => skill.name) }
    } catch (error) {
      return { path, names: [], error: messageOf(error) }
    }
  })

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
const setSkillDiscoverable = (path: string, discoverable: boolean) => {
  const target = canonicalPath(path)

  if (readonlySkill(target) || !target.toLowerCase().endsWith('.md') || !existsSync(target)) {
    return
  }

  const content = readFileSync(target, 'utf-8')
  const next = withModelInvocation(content, discoverable)

  if (next !== content) {
    writeFileSync(target, next, 'utf-8')
  }
}

const pickSkillSources = () => pickMarkdownSources()

export const registerSkills = () => {
  ipcMain.handle(ipcChannels.skills.pick, () => pickSkillSources())
  ipcMain.handle(ipcChannels.skills.inspect, (_event, paths: unknown) =>
    inspectSkillSources(
      Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string')
        : [],
    ),
  )
  ipcMain.handle(ipcChannels.skills.list, (_event, workspaces: unknown) =>
    skillRows(parseSettingsWorkspaces(workspaces)),
  )
  ipcMain.handle(
    ipcChannels.skills.discoverable,
    (_event, path: unknown, discoverable: unknown) => {
      if (typeof path === 'string' && path && typeof discoverable === 'boolean') {
        setSkillDiscoverable(path, discoverable)
      }
    },
  )
  ipcMain.handle(
    ipcChannels.skills.discoverableAll,
    (_event, paths: unknown, discoverable: unknown) => {
      if (!Array.isArray(paths) || typeof discoverable !== 'boolean') {
        return
      }

      const failed: string[] = []

      // One unreadable file must not leave the rest untouched, so each write stands alone
      for (const path of paths) {
        if (typeof path !== 'string' || !path) {
          continue
        }

        try {
          setSkillDiscoverable(path, discoverable)
        } catch (error) {
          failed.push(`${path}: ${messageOf(error)}`)
        }
      }

      if (failed.length) {
        throw new Error(failed.join('\n'))
      }
    },
  )
  ipcMain.handle(ipcChannels.skills.reveal, (_event, path: unknown) => {
    if (typeof path === 'string' && path) {
      shell.showItemInFolder(path)
    }
  })
  ipcMain.handle(ipcChannels.skills.preview, (_event, source: unknown) =>
    remoteSkillCatalog(source),
  )
  ipcMain.handle(ipcChannels.skills.install, (_event, request: unknown) =>
    installRemoteSkills(request),
  )
}
