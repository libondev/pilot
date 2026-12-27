import type { ChatSession } from '../composables/chat/session.js'
import { inject, onUnmounted, provide, type InjectionKey } from 'vue'
import { createChatSession } from '../composables/chat/session.js'

// Symbol.for survives a hot update, so provide and inject still resolve to the same symbol.
const CHAT_SESSION = Symbol.for('fe.chat.session') as InjectionKey<ChatSession>

/** One per chat page, or per panel beside it with `primary: false`; the owner releases what must not outlive the view. */
export const provideChatSession = (options?: { primary?: boolean }) => {
  const session = createChatSession(options)

  provide(CHAT_SESSION, session)

  onUnmounted(session.release)

  return session
}

export const useChatSessionContext = () => {
  const session = inject(CHAT_SESSION)

  if (!session) {
    throw new Error('useChatSessionContext() must run under a chat page')
  }

  return session
}
