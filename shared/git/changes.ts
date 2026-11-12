/** How a path differs from HEAD; a staged and an unstaged edit are the same entry. */
export type GitChangeStatus = 'added' | 'modified' | 'deleted'

export type GitFileChange = {
  /** Relative to the project root, `/` separated the way git spells a path. */
  path: string
  status: GitChangeStatus
  added: number
  removed: number
  binary: boolean
}

/** Why a root shows no files: one broken root must not blank the rest of the workspace. */
export type GitProjectState = 'ok' | 'missing' | 'notRepository' | 'noGit'

export type GitProjectChanges = {
  /** The workspace's own label for the root, else the folder's name. */
  label: string
  /** The root as an absolute path: the patch call names it back. */
  path: string
  state: GitProjectState
  files: GitFileChange[]
}

export type GitWorkspaceChanges = {
  projects: GitProjectChanges[]
  /** The per-file cap was hit, so the list stops before the workspace does. */
  truncated: boolean
}

/**
 * Both sides of one file, as an editor needs them. A conflicted file is not a special case: its
 * worktree side already holds the markers, so `conflict` only explains what the reader is seeing.
 */
export type GitFileText =
  | { ok: true; original: string; current: string; binary: boolean; conflict: boolean }
  | { ok: false; reason: 'missing' | 'unreadable' | 'tooLarge' }
