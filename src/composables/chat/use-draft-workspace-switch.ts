import type { ChatSession } from './session.js'
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import { useContainerName } from '../layout/use-sidebar-tree.js'
import { appSettings } from '../use-app-settings.js'
import { forgetDraft } from './drafts.js'
import { containerOf, requestError } from './state.js'

/** The draft a workspace switch would overwrite, kept until the user confirms or closes the dialog. */
type DraftWorkspaceReplace = { target: string; targetId?: string; name: string }

/** Moving an unsent draft between workspaces, including the two-content confirmation. */
export const useDraftWorkspaceSwitch = (chat: ChatSession) => {
  const router = useRouter()
  const containerName = useContainerName()

  const pendingReplace = ref<DraftWorkspaceReplace | null>(null)
  /** Covers the target-content read too, before `chat.setContainer` starts its own lock. */
  const switching = ref(false)

  const draftHasContent = async (id: string) => {
    if (!api) {
      return false
    }

    const [stored, images] = await Promise.all([api.chat.draft(id), api.chat.draftImages(id)])

    return Boolean(stored?.html.trim() || images.length)
  }

  /** Drops a draft row and its pictures; the mapping is removed separately. */
  const clearDraftRow = async (id: string, containerId: string) => {
    if (!api) {
      return
    }

    await Promise.all([
      api.chat.saveDraft(id, '', containerId, null, null),
      api.chat.saveDraftImages(id, []),
    ]).catch(() => undefined)
  }

  const discardDraft = async (id: string, containerId: string) => {
    forgetDraft(id)
    await clearDraftRow(id, containerId)
  }

  const containerNameOf = (containerId: string) => {
    const target = containerOf(containerId)

    return target ? containerName(target) : containerId
  }

  const moveToWorkspace = async (target: string, targetId?: string) => {
    if (!(await chat.setContainer(target, targetId))) {
      return false
    }

    // The mapping lands first; the target's old row is cleared only once it did
    if (targetId) {
      await clearDraftRow(targetId, target)
    }

    return true
  }

  const switchTo = async (target: string) => {
    const current = chat.chat.value

    if (!current || !chat.draft.value || chat.streaming.value || switching.value) {
      return
    }

    if (target === current.session.containerId) {
      return
    }

    switching.value = true

    try {
      requestError.value = ''

      const mapped = appSettings.value.draftIds[target]
      const targetId = mapped && mapped !== current.session.id ? mapped : undefined
      const currentHasContent = Boolean(
        chat.composer.value.trim() || chat.attachments.value.length,
      )

      let targetHasContent = false

      if (targetId) {
        try {
          targetHasContent = await draftHasContent(targetId)
        } catch (cause) {
          // Deleting a draft whose text could not be read would lose it without asking
          requestError.value = errorText(cause)

          return
        }
      }

      // The read above takes a while; a send that started during it wins, and the workspace stays put
      if (
        !chat.draft.value ||
        chat.streaming.value ||
        chat.chat.value?.session.id !== current.session.id
      ) {
        return
      }

      if (!currentHasContent && targetId && targetHasContent) {
        await discardDraft(current.session.id, current.session.containerId)
        void router.push(`/sessions/${targetId}`)

        return
      }

      if (currentHasContent && targetHasContent) {
        pendingReplace.value = { target, targetId, name: containerNameOf(target) }

        return
      }

      await moveToWorkspace(target, targetId)
    } finally {
      switching.value = false
    }
  }

  const confirmReplace = async () => {
    const pending = pendingReplace.value

    if (!pending) {
      return
    }

    pendingReplace.value = null

    await moveToWorkspace(pending.target, pending.targetId)
  }

  return { pendingReplace, switching, switchTo, confirmReplace }
}
