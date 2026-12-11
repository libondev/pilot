import type { ToolMode } from './tool-catalog.js'
import type { ThinkingLevel } from '@earendil-works/pi-ai'

/** The side agents that run in a context of their own. `advisor` is not one: it has no tool loop. */
const subagentKinds = ['explore', 'worker'] as const

type SubagentKind = (typeof subagentKinds)[number]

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
  /**
   * An exact stop to send, overriding the cheapest one the model declares. Set only where a specific
   * level matters; absent lets `lowestThinkingLevel` pick from what the endpoint accepts.
   */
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
    // Finding and quoting files is a search, not a decision; the cheapest declared stop is enough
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
