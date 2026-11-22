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
 * A file the workspace chain picks up on its own, weakest first. It applies by existing rather than
 * by being in the user's list, so the settings page shows it read-only.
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
