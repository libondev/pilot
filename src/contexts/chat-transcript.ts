import type { ChatApprovalDecision, ChatApprovalPause } from '../../shared/chat/chat.js'
import type { Ref } from 'vue'
import { inject, provide, type InjectionKey } from 'vue'

/**
 * What a transcript needs from its host: the workspace its file links resolve against, the
 * approval card the run is holding, and how to answer it or open a child session.
 */
export type ChatTranscriptContext = {
  containerId: Ref<string | undefined>
  approval: Ref<ChatApprovalPause | undefined>
  answerApproval: (
    requestId: string,
    decision: ChatApprovalDecision,
    remember: boolean,
  ) => Promise<void>
  openSubagent: (childId: string, title: string) => void
}

const CHAT_TRANSCRIPT = Symbol.for('fe.chat.transcript') as InjectionKey<ChatTranscriptContext>

export const provideChatTranscript = (context: ChatTranscriptContext) => {
  provide(CHAT_TRANSCRIPT, context)
}

export const useChatTranscript = () => {
  const context = inject(CHAT_TRANSCRIPT)

  if (!context) {
    throw new Error('useChatTranscript() must run under a chat transcript')
  }

  return context
}
