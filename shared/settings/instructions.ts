/** What the settings page needs per row: the file behind a path, and what it costs in the prompt. */
export type InstructionFileInfo = {
  path: string
  name: string
  bytes: number
  tokens: number
  /** False when the file is gone or unreadable; the row says so instead of vanishing. */
  available: boolean
}

/** Where a discovered file sits in the workspace chain: a root's own file overrides its ancestors'. */
export type InstructionTier = 'ancestor' | 'root'

/**
 * A file the workspace chain picks up on its own, weakest first. It is not in the user's list: it
 * applies by existing, and the settings page shows it read-only so the list matches the prompt.
 */
export type DiscoveredInstructionFile = {
  path: string
  name: string
  tier: InstructionTier
  available: boolean
}

/** One workspace's chain, weakest first. A workspace that discovers nothing is not listed. */
export type InstructionChain = {
  workspace: { id: string; name: string }
  files: DiscoveredInstructionFile[]
}

/** A root's own instruction file, which needs no entry in the list: it is there, so it applies. */
export const workspaceInstructionFile = 'AGENTS.md'
