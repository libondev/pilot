import type { ChatEvent, SquadNote } from '../../../shared/chat/chat.js'
import { onUnmounted, shallowRef, watch } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'

export const useSquadWorkspace = (sessionId: () => string | undefined, enabled: () => boolean) => {
  const notes = shallowRef<SquadNote[]>([])
  const loading = shallowRef(false)

  let loadGen = 0
  let notesGen = 0

  const load = async (id: string) => {
    if (!electronApi) {
      return
    }

    const currentLoad = (loadGen += 1)
    const currentNotes = notesGen
    loading.value = true

    try {
      const nextNotes = await electronApi.chat.squadNotes(id)

      if (sessionId() === id && currentNotes === notesGen) {
        notes.value = nextNotes
      }
    } catch {
      // Keep current snapshot on transient read failure
    } finally {
      if (currentLoad === loadGen) {
        loading.value = false
      }
    }
  }

  watch(
    () => (enabled() ? sessionId() : undefined),
    (id) => {
      loadGen += 1
      notesGen += 1
      loading.value = false
      notes.value = []

      if (id) {
        void load(id)
      }
    },
    { immediate: true },
  )

  const stopListening = electronApi?.chat.onEvent((event: ChatEvent) => {
    const id = sessionId()

    if (!id || !enabled()) {
      return
    }

    if (event.type === 'squad-notes' && event.sessionId === id) {
      notesGen += 1
      notes.value = event.notes
    }
  })

  onUnmounted(() => stopListening?.())

  const saveNote = async (name: string, content: string) => {
    const id = sessionId()

    if (!id || !electronApi) {
      return null
    }

    return electronApi.chat.saveSquadNote(id, name, content)
  }

  const renameNote = async (oldName: string, nextName: string) => {
    const id = sessionId()

    if (!id || !electronApi) {
      return null
    }

    return electronApi.chat.renameSquadNote(id, oldName, nextName)
  }

  const deleteNote = async (name: string) => {
    const id = sessionId()

    if (!id || !electronApi) {
      return false
    }

    return electronApi.chat.deleteSquadNote(id, name)
  }

  const postBoard = async (body: string) => {
    const id = sessionId()

    if (!id || !electronApi) {
      return null
    }

    return electronApi.chat.postSquadBoard(id, body)
  }

  return { notes, loading, saveNote, renameNote, deleteNote, postBoard }
}
