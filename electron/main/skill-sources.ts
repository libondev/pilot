import type { Skill } from '@earendil-works/pi-coding-agent'
import { loadSkills } from '@earendil-works/pi-coding-agent'
import { existsSync } from 'node:fs'
import { canonicalPath } from '../../shared/chat/workspace-file.js'

/**
 * Every folder skills are read from, and what one of them offered. `/name`, the model's catalog and
 * the settings page all read this list, so a name resolves to one file everywhere.
 */

/** One skill folder's skill, once every folder has been read. */
export type ResolvedSkill = {
  name: string
  description: string
  /** The `SKILL.md` itself. */
  path: string
  /** The skill's own folder: a body's relative references resolve against it. */
  folder: string
  disableModelInvocation: boolean
  /** The workspace whose folder offered it, or `null` when every workspace does. */
  workspace: { id: string; name: string } | null
  /** Set when a nearer folder already claims this name; that file is the one `/name` and the model get. */
  shadowedBy?: string
  /** An imported source rather than a folder the app reads by default. */
  imported: boolean
}

/** One folder to read, nearest first; the first folder to offer a name owns it. */
export type SkillSource = {
  path: string
  workspace?: { id: string; name: string }
  imported?: boolean
}

/** A folder that cannot be read contributes nothing rather than hiding the ones below it. */
const readFolder = (path: string): Skill[] => {
  try {
    return loadSkills({
      cwd: path,
      agentDir: path,
      skillPaths: [path],
      includeDefaults: false,
    }).skills
  } catch {
    return []
  }
}

export const resolvedSkills = (sources: readonly SkillSource[]): ResolvedSkill[] => {
  const rows: ResolvedSkill[] = []
  const winners = new Map<string, string>()

  for (const source of sources) {
    if (!existsSync(source.path)) {
      continue
    }

    for (const skill of readFolder(source.path)) {
      const path = canonicalPath(skill.filePath)
      const winner = winners.get(skill.name)

      // One file reached twice (an imported folder that is also a default one) is still one skill
      if (winner === path) {
        continue
      }

      rows.push({
        name: skill.name,
        description: skill.description,
        path,
        folder: skill.baseDir,
        disableModelInvocation: skill.disableModelInvocation,
        workspace: source.workspace ?? null,
        imported: source.imported === true,
        ...(winner === undefined ? {} : { shadowedBy: winner }),
      })

      if (winner === undefined) {
        winners.set(skill.name, path)
      }
    }
  }

  return rows
}
