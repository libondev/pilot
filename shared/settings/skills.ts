/** What the settings page needs per row: which skills a source holds, or why it holds none. */
export type SkillSourceInfo = {
  path: string
  names: string[]
  /** Set when the source could not be read at all; `names` is then empty for a different reason. */
  error?: string
}

/** One skill as the settings page lists it: what enters the prompt, wherever it came from. */
export type SkillRow = {
  name: string
  description: string
  path: string
  /** True when the skill came from a default directory rather than an imported source. */
  auto: boolean
  /**
   * The workspace the skill belongs to, or `null` when every workspace offers it. A workspace's
   * skills are only in that workspace's prompt, so the column is what tells the two kinds apart.
   */
  workspace: { id: string; name: string } | null
  /** `true` keeps the skill out of the prompt: the model cannot find it, `/name` still can. */
  disableModelInvocation: boolean
  /** The skills the build ships live inside the app bundle, so their switch cannot be written. */
  readonly: boolean
}

/**
 * One skill a download source offers, before anything is written. `id` is the skill's folder inside
 * the source — the name the install call hands back — so two skills of one repository never collide.
 */
export type RemoteSkillInfo = {
  id: string
  name: string
  description: string
  /** Files the skill's own folder holds, which is what the dialog counts as "how much comes". */
  files: number
}

/** What a source resolved to: one repository at one ref, and the skills it offers. */
export type RemoteSkillCatalog = {
  /** `owner/repo`, as the source named it. */
  repo: string
  /** The branch, tag or commit the archive was read at. */
  ref: string
  skills: RemoteSkillInfo[]
}

/** Where a download lands: the folder every workspace reads, or one workspace's own. */
export type SkillInstallScope = 'global' | 'workspace'

export type SkillInstallRequest = {
  /** Exactly what the user typed in the dialog; the main process parses it again. */
  source: string
  /** The ids the catalog offered and the user kept. */
  ids: string[]
  scope: SkillInstallScope
  /** The workspace to write into when the scope is `workspace`. */
  root?: string
}

/** One skill that was written: where it landed, and whether it replaced an earlier copy. */
export type SkillInstallResult = {
  name: string
  path: string
  replaced: boolean
}
