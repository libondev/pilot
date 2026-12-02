import type { ToolMode } from './tool-catalog.js'
import type { ThinkingLevel } from '@earendil-works/pi-ai'

/** The side agents that run in a context of their own. `advisor` is not one: it has no tool loop. */
export const subagentKinds = ['explore', 'worker'] as const

export type SubagentKind = (typeof subagentKinds)[number]

export type SubagentProfile = {
  kind: SubagentKind
  /** The name hooks see in `agent_type`. */
  agentType: 'Explore' | 'Worker'
  /** The complete tool list: a side agent has no way to load anything later. */
  toolNames: readonly string[]
  /** `direct` runs read-only under the local review; `gate` runs writes through the parent's gate. */
  execute: 'direct' | 'gate'
  maxSteps: number
  maxToolCalls: number
  defaultMode: ToolMode
  /** Set only where the job is mechanical; absent keeps the endpoint's own level for real work. */
  reasoning?: ThinkingLevel
}

export const subagentProfiles: Record<SubagentKind, SubagentProfile> = {
  explore: {
    kind: 'explore',
    agentType: 'Explore',
    toolNames: ['read', 'grep', 'find', 'ls'],
    execute: 'direct',
    maxSteps: 12,
    maxToolCalls: 24,
    defaultMode: 'always',
    // Finding and quoting files is a search, not a decision; the parent does the thinking
    reasoning: 'low',
  },
  worker: {
    kind: 'worker',
    agentType: 'Worker',
    toolNames: ['read', 'grep', 'find', 'ls', 'edit', 'write'],
    execute: 'gate',
    maxSteps: 8,
    maxToolCalls: 24,
    defaultMode: 'lazy',
  },
}
