import type { ChatCompactionOutcome } from '../../shared/chat/chat.js'
import type { ActionMessage, AppAction } from './types.js'
import { busyBlocked, editingBlocked } from './guards.js'

/** The same wording the context gauge uses after its own compact button. */
const outcomeMessage = (outcome: ChatCompactionOutcome | 'failed' | null): ActionMessage => {
  switch (outcome) {
    case 'compacted':
      return { key: 'chat.context.compacted' }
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

export const compactAction: AppAction = {
  name: 'compact',
  blockedBy: (ctx) => {
    if (ctx.editing) {
      return editingBlocked('compact')
    }

    if (ctx.busy) {
      return busyBlocked('compact')
    }

    return ctx.hasConversation ? null : { key: 'chat.action.compactEmpty' }
  },
  run: async (ctx) => {
    // Cleared now, not after the request: a message typed while the summary is written must survive
    ctx.clearComposer()
    ctx.notice({ key: 'chat.context.compacting' })
    ctx.notice(outcomeMessage(await ctx.compact()))
  },
}
