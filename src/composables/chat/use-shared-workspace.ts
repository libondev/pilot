import type { ChatEvent, SharedNote, SharedTask } from '../../../shared/chat/chat.js'
import { onUnmounted, shallowRef, watch } from 'vue'
import { electronApi } from '../../ipc/electron-api.js'

export const useSharedWorkspace = (sessionId: () => string | undefined, enabled: () => boolean) => {
  const notes = shallowRef<SharedNote[]>([])
  const tasks = shallowRef<SharedTask[]>([])
  const loading = shallowRef(false)

  let loadGen = 0
  let notesGen = 0
  let tasksGen = 0

  const load = async (id: string) => {
    if (!electronApi) {
      return
    }

    const currentLoad = (loadGen += 1)
    const currentNotes = notesGen
    const currentTasks = tasksGen
    loading.value = true

    try {
      const [nextNotes, nextTasks] = await Promise.all([
        electronApi.chat.sharedNotes(id),
        electronApi.chat.sharedTasks(id),
      ])

      if (sessionId() === id && currentNotes === notesGen) {
        notes.value = nextNotes
      }

      if (sessionId() === id && currentTasks === tasksGen) {
        tasks.value = nextTasks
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
      tasksGen += 1
      loading.value = false
      notes.value = []
      tasks.value = []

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

    if (event.type === 'shared-notes' && event.sessionId === id) {
      notesGen += 1
      notes.value = event.notes
    } else if (event.type === 'shared-tasks' && event.sessionId === id) {
      tasksGen += 1
      tasks.value = event.tasks
    }
  })

  onUnmounted(() => stopListening?.())

  const saveNote = async (name: string, content: string) => {
    const id = sessionId()

    if (!id || !electronApi) {
      return null
    }

    return electronApi.chat.saveSharedNote(id, name, content)
  }

  const renameNote = async (oldName: string, nextName: string) => {
    const id = sessionId()

    if (!id || !electronApi) {
      return null
    }

    return electronApi.chat.renameSharedNote(id, oldName, nextName)
  }

  const deleteNote = async (name: string) => {
    const id = sessionId()

    if (!id || !electronApi) {
      return false
    }

    return electronApi.chat.deleteSharedNote(id, name)
  }

  return {
    notes,
    tasks,
    loading,
    saveNote,
    renameNote,
    deleteNote,
  }
}
