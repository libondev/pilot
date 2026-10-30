import type { ChatSession } from '../composables/chat/session.js'
import { inject, onUnmounted, provide, type InjectionKey } from 'vue'
import { createChatSession } from '../composables/chat/session.js'

// Symbol.for registers globally: after a hot update re-evaluates this module, provide and inject
// still resolve to the same symbol instead of each getting a fresh one.
const CHAT_SESSION = Symbol.for('fe.chat.session') as InjectionKey<ChatSession>

// One per chat page: the page owns the conversation state and the parts of it that must not outlive
// the view, and releases the rest when it goes away.
export const provideChatSession = () => {
  const session = createChatSession()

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
