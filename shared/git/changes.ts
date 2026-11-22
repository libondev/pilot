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

/** A rename names both sides. */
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
  /** Absolute, so the file call can name it back. */
  path: string
  state: GitProjectState
  files: GitFileChange[]
}

export type GitWorkspaceChanges = {
  projects: GitProjectChanges[]
  /** The cap was hit, so the list stops before the workspace does. */
  truncated: boolean
}

/** Worktree content that differs from the index: what discarding unstaged changes drops. */
export type GitUnstagedFile = {
  path: string
  added: number
  removed: number
  binary: boolean
}

export type GitUnstagedProject = {
  label: string
  path: string
  state: GitProjectState
  files: GitUnstagedFile[]
}

export type GitUnstaged = {
  projects: GitUnstagedProject[]
  /** Every path across the projects, so the dialog can say how much would go. */
  files: number
}

export type GitDiscardResult = {
  /** Paths whose unstaged content was dropped, counted before the restore. */
  files: number
  /** Roots git could not restore, with its own words. */
  failures: { path: string; reason: string }[]
}

/** A conflicted file's `current` already holds the markers. */
export type GitFileText =
  | { ok: true; original: string; current: string; binary: boolean }
  | { ok: false; reason: 'missing' | 'unreadable' | 'tooLarge' }
