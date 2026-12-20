import type { WorkspaceLocation } from '../workspace/connections.js'
import type { SkillInfo, SourceInfo } from 'skills'

/** A skill as the settings page lists it, wherever it came from. */
export type SkillRow = {
  name: string
  description: string
  path: string
  /**
   * The folder the user added for this skill alone, or `null` when it was found in a folder the app
   * reads on its own. The folder is the row's identity on the settings page.
   */
  added: string | null
  /**
   * The workspace the skill belongs to, or `null` when every workspace offers it; a workspace's
   * skills only reach that workspace's prompt.
   */
  workspace: { id: string; name: string } | null
  /** `true` keeps the skill out of the prompt: the model cannot find it, `/name` still can. */
  disableModelInvocation: boolean
  /** Shared `readonly` because the build ships these inside the app bundle. */
  readonly: boolean
  /** `true` when deleting removes files from a remote workspace rather than the system trash. */
  remote: boolean
  /** Set when a nearer folder already claims this name; that file is the one every reader gets. */
  shadowedBy?: string
}

/** What `/name` sends: the skill the menu offered, and the rest of that line as its arguments. */
export type SkillExpandRequest = {
  name: string
  path: string
  args: string
}

/** One skill a download source offers. `id` is its path inside the source, or its name. */
export type RemoteSkillInfo = SkillInfo & { id: string }

/** What a source resolved to, and the skills it offers, one row per name: one name is one folder. */
export type RemoteSkillCatalog = {
  source: SourceInfo
  /** SKILL.md files the walk skipped as invalid, so the list is shorter than the tree suggests. */
  skipped: number
  skills: RemoteSkillInfo[]
}

/** Where a download lands: the folder every workspace reads, or one workspace's own. */
type SkillInstallScope = 'global' | 'workspace'

export type SkillInstallRequest = {
  /** Exactly what the user typed in the dialog. */
  source: string
  ids: string[]
  scope: SkillInstallScope
  /** The workspace folders to write into when the scope is `workspace`: every one gets a copy. */
  roots?: WorkspaceLocation[]
  /** Set only after the dialog showed which installed skills the same request would replace. */
  overwrite?: boolean
}
