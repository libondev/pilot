import type { ChatApprovalDecision, ChatApprovalPause } from '../../shared/chat/chat.js'
import type { Ref } from 'vue'
import { inject, provide, type InjectionKey } from 'vue'
import { provideMarkdownContainer } from './markdown.js'

/**
 * What a transcript needs from its host: the workspace its file links resolve against, the
 * approval card the run is holding, and how to answer it.
 */
type ChatTranscriptContext = {
  containerId: Ref<string | undefined>
  approval: Ref<ChatApprovalPause | undefined>
  answerApproval: (
    requestId: string,
    decision: ChatApprovalDecision,
    remember: boolean,
  ) => Promise<void>
}

const CHAT_TRANSCRIPT = Symbol.for('fe.chat.transcript') as InjectionKey<ChatTranscriptContext>

export const provideChatTranscript = (context: ChatTranscriptContext) => {
  provide(CHAT_TRANSCRIPT, context)
  provideMarkdownContainer(context.containerId)
}

export const useChatTranscript = () => {
  const context = inject(CHAT_TRANSCRIPT)

  if (!context) {
    throw new Error('useChatTranscript() must run under a chat transcript')
  }

  return context
}
