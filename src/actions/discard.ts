import type { AppAction } from './types.js'
import ChatDiscardDialog from '../components/chat/ChatDiscardDialog.vue'
import { busyBlocked, editingBlocked } from './guards.js'

export const discardAction: AppAction = {
  name: 'discard',
  blockedBy: (ctx) =>
    ctx.editing ? editingBlocked('discard') : ctx.busy ? busyBlocked('discard') : null,
  dialog: ChatDiscardDialog,
}
