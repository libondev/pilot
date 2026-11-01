import type { ChatModeInfo } from '../../../shared/chat/chat.js'
import { onBeforeUnmount, onMounted, readonly, ref } from 'vue'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'

/**
 * The modes a conversation can run in. The list is global — the built-ins, then the user's
 * `~/.agents` files — so it is read once and re-read when the window regains focus, which is when a
 * file added meanwhile becomes visible. Both readers (the composer's picker and the settings list)
 * share it, so they cannot disagree about when the list is stale.
 */
export const useChatModes = () => {
  const modes = ref<ChatModeInfo[]>([])
  const error = ref('')

  const refresh = async () => {
    if (!api) {
      return
    }

    try {
      modes.value = await api.chat.modes()
      error.value = ''
    } catch (cause) {
      error.value = errorText(cause)
    }
  }

  onMounted(refresh)
  onMounted(() => window.addEventListener('focus', refresh))
  onBeforeUnmount(() => window.removeEventListener('focus', refresh))

  return { modes: readonly(modes), error: readonly(error), refresh }
}
