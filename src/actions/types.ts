import type { ChatCompactionOutcome } from '../../shared/chat/chat.js'
import type { Component } from 'vue'

/**
 * A built-in slash entry that acts on the app instead of becoming a message. It is code, not a
 * command file: a workspace's `.agents/commands` must never be able to grant one.
 */
export type AppAction = {
  name: string
  /** Why it cannot run now; the composer shows this instead of running it. */
  blockedBy?: (ctx: ActionContext) => ActionMessage | null
  /** A dialog that owns the flow and emits `done`; it replaces `run`. */
  dialog?: Component
  run?: (ctx: ActionContext) => void | Promise<void>
}

/** A message returned as an i18n key, so the composer translates it with the active locale. */
export type ActionMessage = {
  key: string
  named?: Record<string, unknown>
  count?: number
  error?: boolean
}

export type ActionContext = {
  readonly containerId: string
  /** The conversation exists, is saved, and has at least one message. */
  readonly hasConversation: boolean
  /** The composer is editing an earlier message. */
  readonly editing: boolean
  /** A reply or a compaction is in flight. */
  readonly busy: boolean
  clearComposer: () => void
  focus: () => void
  notice: (message: ActionMessage | null) => void
  compact: () => Promise<ChatCompactionOutcome | 'failed' | null>
}
