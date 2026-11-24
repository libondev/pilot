import type { ActionMessage } from './types.js'

/** The two refusals every action shares: the box is editing, or a turn is still in flight. */
export const editingBlocked = (name: string): ActionMessage => ({
  key: 'chat.action.blockedEditing',
  named: { name },
  error: true,
})

export const busyBlocked = (name: string): ActionMessage => ({
  key: 'chat.action.blockedBusy',
  named: { name },
  error: true,
})
