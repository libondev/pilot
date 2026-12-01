import type { AppAction } from './types.js'
import ChatDiscardDialog from '../components/chat/ChatDiscardDialog.vue'
import { busyBlocked, editingBlocked } from './guards.js'

export const discardAction: AppAction = {
  name: 'discard',
  blockedBy: (ctx) => {
    if (ctx.editing) {
      return editingBlocked('discard')
    }

    if (ctx.busy) {
      return busyBlocked('discard')
    }

    return null
  },
  dialog: ChatDiscardDialog,
}
