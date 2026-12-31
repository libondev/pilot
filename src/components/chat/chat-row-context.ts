import type {
  ChatContextCompaction,
  ChatMessage,
  ChatSubagentSummary,
} from '../../../shared/chat/chat.js'
import type { ComputedRef, InjectionKey, Ref, ShallowRef } from 'vue'
import { inject, provide } from 'vue'

export interface ChatRowContext {
  subagents: Readonly<Ref<readonly ChatSubagentSummary[] | undefined>>
  lastReplyId: ComputedRef<string | undefined>
  streaming: Readonly<Ref<boolean>>
  writable: ComputedRef<boolean>
  editing: Readonly<Ref<boolean>>
  switchingVariant: Readonly<Ref<boolean>>
  continuing: Readonly<Ref<boolean>>
  regenerating: Readonly<Ref<boolean>>
  forkingSeq: ShallowRef<number | undefined>
  compactionPoint: ComputedRef<ChatContextCompaction | undefined>
  compactionLabel: ComputedRef<string>
  compactionSummaryOpen: ComputedRef<boolean>
  switchVariant: (messageId: string, direction: -1 | 1, event?: MouseEvent) => void
  continueReply: (messageId: string) => void
  fork: (seq: number) => void
  regenerate: (messageId: string) => void
  rewind: (item: ChatMessage) => void
  toggleCompactionSummary: (compaction: ChatContextCompaction) => void
}

const CHAT_ROW_CONTEXT = Symbol.for('fe.chat.row-context') as InjectionKey<ChatRowContext>

export const provideChatRowContext = (context: ChatRowContext) => {
  provide(CHAT_ROW_CONTEXT, context)
}

export const useChatRowContext = () => {
  const context = inject(CHAT_ROW_CONTEXT)

  if (!context) {
    throw new Error('useChatRowContext() must run under ChatView')
  }

  return context
}
