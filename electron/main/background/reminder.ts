import type { Message } from '@earendil-works/pi-ai'
import { backgroundReminderOf } from './registry.js'

/** Attaches the reminder as a trailing text block on a user message, never changing the stored copy. */
export const appendBackgroundReminder = (messages: Message[], text: string): Message[] => {
  const last = messages.at(-1)

  if (!text || last?.role !== 'user') {
    return messages
  }

  const reminder = { type: 'text' as const, text: `<system-reminder>${text}</system-reminder>` }
  const content =
    typeof last.content === 'string'
      ? [{ type: 'text' as const, text: last.content }, reminder]
      : [...last.content, reminder]

  return [...messages.slice(0, -1), { ...last, content }]
}

/**
 * Tells the model what is still running when a new user turn asks for something else. Attached to
 * the request copy only, never stored, so the frozen prompt and the session transcript stay untouched.
 */
export const withBackgroundReminder = (messages: Message[], sessionId: string): Message[] =>
  appendBackgroundReminder(messages, backgroundReminderOf(sessionId))
