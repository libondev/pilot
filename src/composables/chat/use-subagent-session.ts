import type { ChatEvent, ChatSessionState } from '../../../shared/chat/chat.js'
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { applyChatEvent } from './chat-reduce.js'

/** One child subagent's live session state: the snapshot, then the events that keep it current. */
export const useSubagentSession = (sessionId: () => string) => {
  const { t } = useI18n()

  const state = shallowRef<ChatSessionState | null>(null)
  const loading = shallowRef(false)
  const failure = shallowRef('')

  const load = async (id: string) => {
    if (!id || !api) {
      return
    }

    loading.value = true
    failure.value = ''

    try {
      const loaded = await api.chat.get(id)

      if (sessionId() === id) {
        state.value = loaded

        if (!loaded) {
          failure.value = t('chat.subagents.title')
        }
      }
    } catch (cause) {
      if (sessionId() === id) {
        failure.value = errorText(cause)
      }
    } finally {
      if (sessionId() === id) {
        loading.value = false
      }
    }
  }

  watch(
    sessionId,
    (id) => {
      state.value = null

      if (id) {
        void load(id)
      }
    },
    { immediate: true },
  )

  const stopListening = api?.chat.onEvent((event: ChatEvent) => {
    const current = state.value

    if (!current || !('sessionId' in event)) {
      return
    }

    const next = applyChatEvent(current, event)

    if (next) {
      state.value = next
    }
  })
  onUnmounted(() => stopListening?.())

  const session = computed(() => state.value?.session)
  const streaming = computed(() => state.value?.streaming === true)
  const approval = computed(() => state.value?.approval)
  const lastMessage = computed(() => session.value?.messages.at(-1))
  const canContinue = computed(
    () =>
      !streaming.value &&
      lastMessage.value?.role === 'assistant' &&
      lastMessage.value.interrupted === true,
  )

  return { state, loading, failure, session, streaming, approval, canContinue }
}
