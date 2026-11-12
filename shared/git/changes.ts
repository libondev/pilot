/** How a path differs from HEAD; a staged and an unstaged edit are the same entry. */
export type GitChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed'

export type GitFileChange = {
  /** Relative to the project root, `/` separated the way git spells a path. */
  path: string
  /** Where the file was before the rename git reported, else null. */
  from: string | null
  status: GitChangeStatus
  /** Unmerged: the worktree file still holds the conflict markers. */
  conflict: boolean
  added: number
  removed: number
  binary: boolean
}

/** What the panel asks one file's two versions for; a rename names both sides. */
export type GitFileRequest = {
  path: string
  from: string | null
  status: GitChangeStatus
}

/** Why a root shows no files: one broken root must not blank the rest of the workspace. */
export type GitProjectState = 'ok' | 'missing' | 'notRepository' | 'noGit'

export type GitProjectChanges = {
  /** The workspace's own label for the root, else the folder's name. */
  label: string
  /** The root as an absolute path: the file call names it back. */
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
 * worktree side already holds the markers.
 */
export type GitFileText =
  | { ok: true; original: string; current: string; binary: boolean }
  | { ok: false; reason: 'missing' | 'unreadable' | 'tooLarge' }
