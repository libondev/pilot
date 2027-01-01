import type { ChatCompactionOutcome } from '../../shared/chat/chat.js'
import type { Component } from 'vue'
import ChatDiscardDialog from '../components/chat/ChatDiscardDialog.vue'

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

const blockedWhileActive = (name: string, ctx: ActionContext): ActionMessage | null => {
  if (ctx.editing) {
    return { key: 'chat.action.blockedEditing', named: { name }, error: true }
  }

  if (ctx.busy) {
    return { key: 'chat.action.blockedBusy', named: { name }, error: true }
  }

  return null
}

/** A compaction that worked left its marker in the transcript; only a non-outcome needs a notice. */
const outcomeMessage = (outcome: ChatCompactionOutcome | 'failed' | null): ActionMessage | null => {
  switch (outcome) {
    case 'compacted':
      return null
    case 'nothing-to-cut':
      return { key: 'chat.context.compactNoCut' }
    case 'not-worth-cutting':
      return { key: 'chat.context.compactNotWorth' }
    case 'cancelled':
      return { key: 'chat.context.compactCancelled' }
    case 'failed':
      return { key: 'chat.context.compactFailed', error: true }
    default:
      return { key: 'chat.action.compactUnavailable', error: true }
  }
}

const compactAction: AppAction = {
  name: 'compact',
  blockedBy: (ctx) =>
    blockedWhileActive('compact', ctx) ??
    (ctx.hasConversation ? null : { key: 'chat.action.compactEmpty' }),
  run: async (ctx) => {
    // Cleared now, not after the request: a message typed while the summary is written must survive
    ctx.clearComposer()
    ctx.notice({ key: 'chat.context.compacting' })
    ctx.notice(outcomeMessage(await ctx.compact()))
  },
}

const discardAction: AppAction = {
  name: 'discard',
  blockedBy: (ctx) => blockedWhileActive('discard', ctx),
  dialog: ChatDiscardDialog,
}

/**
 * Application actions. They live in code because they carry capabilities; a command file can only
 * expand into a prompt. The list is also the reserved-name set: an action beats a command of the
 * same name in the slash menu.
 */
export const appActions: readonly AppAction[] = [compactAction, discardAction]

export const actionDescription = (
  name: string,
  te: (key: string) => boolean,
  t: (key: string) => string,
) => {
  const key = `chat.action.${name}`

  return te(key) ? t(key) : ''
}
