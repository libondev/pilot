import { useCopyClick } from 'pxd/composables/use-copy-click'
import { shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import { requestError } from './state.js'

type ChatTransferContext = {
  /** The conversation the header acts on: the route's, or the open draft's once it has one. */
  sessionId: () => string | undefined
}

/** The header's occasional actions: copy the id, export the conversation, import one from a file. */
export const useChatTransfer = ({ sessionId }: ChatTransferContext) => {
  const router = useRouter()
  const { t } = useI18n()
  const { copyText } = useCopyClick()

  const exporting = shallowRef(false)
  const importing = shallowRef(false)

  const copySessionId = async () => {
    const id = sessionId()

    if (!id) {
      return
    }

    requestError.value = ''

    try {
      await copyText(id)
    } catch (cause) {
      requestError.value = errorText(cause)
    }
  }

  const exportChat = async () => {
    const id = sessionId()

    if (!id || exporting.value) {
      return
    }

    requestError.value = ''
    exporting.value = true

    try {
      await electronApi?.chat.exportChat(id)
    } catch (cause) {
      requestError.value = errorText(cause)
    } finally {
      exporting.value = false
    }
  }

  const importChat = async () => {
    if (importing.value) {
      return
    }

    requestError.value = ''
    importing.value = true

    try {
      const id = await electronApi?.chat.importChat(t('chat.importedTitle'))

      if (id) {
        await router.push(`/sessions/${id}`)
      }
    } catch (cause) {
      requestError.value = errorText(cause)
    } finally {
      importing.value = false
    }
  }

  return { exporting, importing, copySessionId, exportChat, importChat }
}
