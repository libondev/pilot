import type { NamedRoot } from '../../shared/chat/workspace-roots.js'
import type { SkillRow, SkillSourceInfo } from '../../shared/settings/skills.js'
import type { OpenDialogOptions } from 'electron'
import { formatSkillsForPrompt, loadSkills } from '@earendil-works/pi-coding-agent'
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { canonicalPath } from '../../shared/chat/workspace-file.js'
import { messageOf } from '../../shared/core/guards.js'
import { ipcChannels } from '../../shared/ipc/channels.js'
import { settingsKeys } from '../../shared/settings/settings-keys.js'
import { readSettings } from '../../shared/settings/settings.js'
import { parseSkillSources } from '../../shared/settings/skills.js'

// Workspace folders first: `loadSkills` keeps the first skill of a name, so the nearer one wins —
// the same precedence templates and instruction files have
const defaultSkillDirs = (roots: readonly NamedRoot[]) =>
  [
    ...roots.map((root) => join(root.path, '.agents', 'skills')),
    join(homedir(), '.agents', 'skills'),
  ].filter((dir) => existsSync(dir))

const enabledSkillPaths = () =>
  parseSkillSources(readSettings()[settingsKeys.skills.files])
    .filter((entry) => entry.enabled)
    .map((entry) => canonicalPath(entry.path))

const loadFor = (roots: readonly NamedRoot[], skillPaths: readonly string[]) =>
  loadSkills({
    cwd: roots[0]?.path ?? homedir(),
    agentDir: join(homedir(), '.agents'),
    skillPaths: [...skillPaths],
    includeDefaults: false,
  })

/** The system-prompt block, or an empty string when nothing holds a skill. */
export const skillsHint = (roots: readonly NamedRoot[]): string => {
  const { skills } = loadFor(roots, [...defaultSkillDirs(roots), ...enabledSkillPaths()])

  return skills.length ? formatSkillsForPrompt(skills, 'read') : ''
}

/**
 * Every skill the prompt holds, one row each — the default directories and the imported sources
 * alike. Canonical paths dedupe across the two, mirroring what a run would actually send.
 */
export const skillRows = (roots: readonly NamedRoot[]): SkillRow[] => {
  const rows: SkillRow[] = []
  const seen = new Set<string>()

  const push = (
    skills: readonly {
      name: string
      description: string
      filePath: string
      disableModelInvocation: boolean
    }[],
    auto: boolean,
  ) => {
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
        disableModelInvocation: skill.disableModelInvocation,
      })
    }
  }

  push(loadFor(roots, defaultSkillDirs(roots)).skills, true)

  for (const path of enabledSkillPaths()) {
    try {
      push(loadFor([], [path]).skills, false)
    } catch {
      // A broken source still shows its other rows; the source row itself carries the error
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

const pickSkillSources = async (): Promise<string[]> => {
  const options: OpenDialogOptions = {
    properties: ['openFile', 'openDirectory', 'multiSelections'],
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  }
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)

  // Canonical, so the list holds one spelling per source and adding the same one twice is a no-op
  return picked.canceled ? [] : picked.filePaths.map(canonicalPath)
}

export const registerSkills = () => {
  ipcMain.handle(ipcChannels.skills.pick, () => pickSkillSources())
  ipcMain.handle(ipcChannels.skills.inspect, (_event, paths: unknown) =>
    inspectSkillSources(
      Array.isArray(paths)
        ? paths.filter((entry): entry is string => typeof entry === 'string')
        : [],
    ),
  )
  ipcMain.handle(ipcChannels.skills.list, (_event, roots: unknown) =>
    skillRows(
      Array.isArray(roots)
        ? roots
            .filter((entry): entry is string => typeof entry === 'string' && entry !== '')
            .map((path) => ({ label: basename(path), path }))
        : [],
    ),
  )
  ipcMain.handle(ipcChannels.skills.reveal, (_event, path: unknown) => {
    if (typeof path === 'string' && path) {
      shell.showItemInFolder(path)
    }
  })
}
