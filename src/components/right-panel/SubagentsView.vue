<script setup lang="ts">
import type { SharedNote } from '../../../shared/chat/chat.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import ITablerFileText from '~icons/tabler/file-text'
import ITablerListCheck from '~icons/tabler/list-check'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerPlus from '~icons/tabler/plus'
import ITablerTimeline from '~icons/tabler/timeline'
import ITablerX from '~icons/tabler/x'
import { useSharedWorkspace } from '../../composables/chat/use-shared-workspace.js'
import { useSubagents } from '../../composables/chat/use-subagents.js'
import { useInlineRename } from '../../composables/layout/use-inline-rename.js'
import { errorText } from '../../i18n/errors.js'
import SubagentHeader from './SubagentHeader.vue'
import SubagentTasks from './SubagentTasks.vue'
import SubagentThread from './SubagentThread.vue'
import SubagentTimeline from './SubagentTimeline.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()

const parentId = computed(() => (props.target.kind === 'subagents' ? props.target.sessionId : ''))
const shared = computed(() => props.target.kind === 'subagents' && props.target.shared === true)

const activeTab = shallowRef<'members' | 'tasks' | 'notes' | 'timeline'>('timeline')
const selectedId = shallowRef('')
const { items } = useSubagents(() => parentId.value)
const {
  notes,
  tasks,
  saveNote,
  renameNote: renameSavedNote,
  deleteNote,
} = useSharedWorkspace(
  () => parentId.value,
  () => shared.value,
)

const doneTaskCount = computed(() => tasks.value.filter((task) => task.status === 'done').length)

const viewValue = computed(() =>
  activeTab.value === 'members' ? selectedId.value : activeTab.value,
)

const handleSelect = (value: string) => {
  if (value === 'tasks' || value === 'notes' || value === 'timeline') {
    activeTab.value = value
    return
  }

  activeTab.value = 'members'
  selectedId.value = value
}

// The reader's pick sticks while the member exists; otherwise the one that needs them comes first.
watch(
  items,
  (list) => {
    const focusId = props.target.kind === 'subagents' ? props.target.childId : undefined

    if (focusId && list.some((item) => item.id === focusId)) {
      activeTab.value = 'members'
      selectedId.value = focusId
      return
    }

    if (list.some((item) => item.id === selectedId.value)) {
      return
    }

    const next =
      list.find((item) => item.waiting) ?? list.find((item) => item.running) ?? list.at(0)

    selectedId.value = next?.id ?? ''
  },
  { immediate: true },
)

watch(
  () => (props.target.kind === 'subagents' ? props.target.childId : undefined),
  (childId) => {
    if (childId && items.value.some((item) => item.id === childId)) {
      activeTab.value = 'members'
      selectedId.value = childId
    }
  },
  { immediate: true },
)

// Notes state
const activeNoteName = shallowRef('')
const noteContentDraft = shallowRef('')
// Last content known to sit in storage for the active note; a draft that differs has unsaved edits.
const syncedContent = shallowRef('')
const pendingNewNote = shallowRef('')
const pendingDeleteNote = shallowRef('')
const saveState = shallowRef<'idle' | 'saving' | 'saved'>('idle')

const saveLabel = computed(() =>
  saveState.value === 'saving'
    ? t('rightPanel.shared.notes.saving')
    : t('rightPanel.shared.notes.saved'),
)

let contentTimer: ReturnType<typeof setTimeout> | undefined

const persistNote = async (name: string, content: string) => {
  saveState.value = 'saving'

  try {
    await saveNote(name, content)

    if (activeNoteName.value === name) {
      syncedContent.value = content
    }

    saveState.value = 'saved'
  } catch (cause) {
    if (activeNoteName.value === name) {
      saveState.value = 'idle'
    }

    useMessage(errorText(cause), { variant: 'error' })
  }
}

const flushContent = () => {
  clearTimeout(contentTimer)
  contentTimer = undefined

  const name = activeNoteName.value
  const content = noteContentDraft.value

  if (!name || content === syncedContent.value) {
    return
  }

  void persistNote(name, content)
}

onUnmounted(() => {
  flushContent()
  window.removeEventListener('beforeunload', flushContent)
})

// Unmount does not run when the window closes, but the IPC message is sent before the page dies.
window.addEventListener('beforeunload', flushContent)

watch(noteContentDraft, (content) => {
  const name = activeNoteName.value

  if (!name) {
    return
  }

  clearTimeout(contentTimer)
  contentTimer = undefined
  saveState.value = 'idle'

  if (content === syncedContent.value) {
    return
  }

  contentTimer = setTimeout(() => {
    contentTimer = undefined

    if (content === syncedContent.value) {
      return
    }

    void persistNote(name, content)
  }, 500)
})

const openNote = (note: SharedNote) => {
  flushContent()
  activeNoteName.value = note.name
  syncedContent.value = note.content
  noteContentDraft.value = note.content
  saveState.value = 'idle'
}

const pickNote = (value: unknown) => {
  if (typeof value !== 'string' || value === activeNoteName.value) {
    return
  }

  const note = notes.value.find((entry) => entry.name === value)

  if (note) {
    openNote(note)
  }
}

const renameNote = async (oldName: string, next: string) => {
  clearTimeout(contentTimer)
  contentTimer = undefined

  if (notes.value.some((note) => note.name === next)) {
    useMessage(t('rightPanel.shared.notes.exists', { name: next }), { variant: 'error' })
    void discardPendingNewNote(oldName)
    return
  }

  const wasActive = activeNoteName.value === oldName

  try {
    if (wasActive && noteContentDraft.value !== syncedContent.value) {
      await saveNote(oldName, noteContentDraft.value)
      syncedContent.value = noteContentDraft.value
    }

    const saved = await renameSavedNote(oldName, next)

    if (!saved) {
      return
    }

    if (pendingNewNote.value === oldName) {
      pendingNewNote.value = ''
    }

    // The save event lands before this resolves and can clear the open name, so restore it here
    if (wasActive) {
      activeNoteName.value = saved.name
    }
  } catch (cause) {
    useMessage(errorText(cause), { variant: 'error' })
    void discardPendingNewNote(oldName)
  }
}

const isEmptyNote = (name: string) =>
  !(activeNoteName.value === name && noteContentDraft.value.trim()) &&
  !notes.value.find((note) => note.name === name)?.content.trim()

const discardPendingNewNote = async (name: string) => {
  if (pendingNewNote.value !== name) {
    return
  }

  pendingNewNote.value = ''

  if (!isEmptyNote(name)) {
    return
  }

  try {
    await deleteNote(name)

    if (activeNoteName.value === name) {
      activeNoteName.value = ''
      syncedContent.value = ''
      noteContentDraft.value = ''
    }
  } catch (cause) {
    useMessage(errorText(cause), { variant: 'error' })
  }
}

const { renaming, renameText, renameInput, beginRename, cancelRename, commitRename } =
  useInlineRename({
    nameOf: (name) => name,
    commit: (name, next) => void renameNote(name, next),
  })

const abortRename = () => {
  const name = renaming.value
  cancelRename()
  void discardPendingNewNote(name)
}

const commitNoteRename = () => {
  const name = renaming.value
  const next = renameText.value.trim()
  commitRename()

  if (!next) {
    void discardPendingNewNote(name)
    return
  }

  if (next === name && pendingNewNote.value === name) {
    pendingNewNote.value = ''
  }
}

const commitNoteRenameOnEnter = (event: KeyboardEvent) => {
  if (event.isComposing) {
    return
  }

  event.preventDefault()
  commitNoteRename()
}

const setRenameInput = (element: unknown) => {
  if (element instanceof HTMLInputElement) {
    renameInput.value = element
  }
}

const newNote = async () => {
  flushContent()

  let name = 'note.md'

  for (let index = 2; notes.value.some((note) => note.name === name); index += 1) {
    name = `note-${index}.md`
  }

  try {
    const saved = await saveNote(name, '')

    if (!saved) {
      return
    }

    activeNoteName.value = saved.name
    syncedContent.value = ''
    noteContentDraft.value = ''
    pendingNewNote.value = saved.name
    saveState.value = 'idle'
    beginRename(saved.name)
  } catch (cause) {
    useMessage(errorText(cause), { variant: 'error' })
  }
}

watch(notes, (list) => {
  if (!activeNoteName.value && list.length) {
    openNote(list[0])
    return
  }

  if (!activeNoteName.value) {
    return
  }

  const updated = list.find((entry) => entry.name === activeNoteName.value)

  if (!updated) {
    activeNoteName.value = ''
    syncedContent.value = ''
    return
  }

  // Own saves come back through the same broadcast; only a change past the synced copy is external.
  if (updated.content === syncedContent.value) {
    return
  }

  clearTimeout(contentTimer)
  contentTimer = undefined

  if (noteContentDraft.value === syncedContent.value) {
    syncedContent.value = updated.content
    noteContentDraft.value = updated.content
    return
  }

  syncedContent.value = updated.content
  useMessage(t('rightPanel.shared.notes.updatedExternally', { name: updated.name }), {
    variant: 'warning',
  })

  const name = activeNoteName.value
  contentTimer = setTimeout(() => {
    contentTimer = undefined

    if (activeNoteName.value !== name || noteContentDraft.value === syncedContent.value) {
      return
    }

    void persistNote(name, noteContentDraft.value)
  }, 500)
})

const deleteDescription = computed(() =>
  t('rightPanel.shared.notes.deleteDescription', { name: pendingDeleteNote.value }),
)

const handleDeleteNote = async () => {
  const name = pendingDeleteNote.value

  if (!name) {
    return
  }

  pendingDeleteNote.value = ''

  try {
    await deleteNote(name)

    if (activeNoteName.value === name) {
      activeNoteName.value = ''
      syncedContent.value = ''
      noteContentDraft.value = ''
      saveState.value = 'idle'
    }
  } catch (cause) {
    useMessage(errorText(cause), { variant: 'error' })
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <SubagentHeader
      v-if="shared || items.length"
      :items="items"
      :selected-id="viewValue"
      @select="handleSelect"
    >
      <template #extra>
        <PToggleButton value="timeline">
          <ITablerTimeline class="size-em" />
          {{ t('rightPanel.subagents.timeline') }}
        </PToggleButton>
        <PToggleButton v-if="shared" value="tasks">
          <ITablerListCheck class="size-em" />
          {{ t('rightPanel.shared.tabs.tasks') }}
          <span v-if="tasks.length" class="text-foreground-secondary tabular-nums">
            {{
              t('rightPanel.shared.tasks.progress', { done: doneTaskCount, total: tasks.length })
            }}
          </span>
        </PToggleButton>
        <PToggleButton v-if="shared" value="notes">
          <ITablerFileText class="size-em" />
          {{ t('rightPanel.shared.tabs.notes') }}
        </PToggleButton>
        <span class="h-4 w-px shrink-0 self-center bg-gray-400 last:hidden" />
      </template>
    </SubagentHeader>

    <template v-if="activeTab === 'members'">
      <div
        v-if="items.length === 0"
        class="flex flex-1 items-center justify-center p-4 text-sm text-foreground-secondary"
      >
        {{ t('rightPanel.subagents.empty') }}
      </div>

      <SubagentThread v-else-if="selectedId" :session-id="selectedId" class="min-h-0 flex-1" />
    </template>

    <template v-else-if="activeTab === 'tasks'">
      <SubagentTasks :tasks="tasks" class="min-h-0 flex-1" />
    </template>

    <template v-else-if="activeTab === 'notes'">
      <div class="flex min-h-0 flex-1 flex-col">
        <PPopconfirm
          trigger-selector="[data-remove-note]"
          :heading="t('rightPanel.shared.notes.delete')"
          :description="deleteDescription"
          :confirm-text="t('rightPanel.shared.notes.deleteConfirm')"
          confirm-variant="error"
          position="bottom-end"
          @confirm="handleDeleteNote"
        >
          <div class="flex min-h-10.25 w-full min-w-0 flex-wrap items-center gap-1 border-b p-1.5">
            <PButton
              size="xs"
              icon-only
              variant="ghost"
              :title="t('rightPanel.shared.notes.new')"
              :aria-label="t('rightPanel.shared.notes.new')"
              @click="newNote"
            >
              <ITablerPlus />
            </PButton>

            <PButton
              size="xs"
              icon-only
              variant="ghost"
              :disabled="!activeNoteName || Boolean(renaming)"
              :title="t('rightPanel.shared.notes.rename')"
              :aria-label="t('rightPanel.shared.notes.rename')"
              @click="beginRename(activeNoteName)"
            >
              <ITablerPencil />
            </PButton>

            <PToggleButtonGroup
              :model-value="activeNoteName"
              :multiple="false"
              variant="ghost"
              gap="1"
              size="xs"
              class="min-w-0 flex-1"
              @update:model-value="pickNote"
            >
              <template v-for="note in notes" :key="note.name">
                <input
                  v-if="renaming === note.name"
                  :ref="setRenameInput"
                  v-model="renameText"
                  spellcheck="false"
                  :placeholder="t('rightPanel.shared.notes.namePlaceholder')"
                  class="h-7 w-max min-w-0 appearance-none rounded-sm border px-1.5 text-xs outline-none"
                  :class="
                    activeNoteName === note.name
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-gray-400 bg-background-100'
                  "
                  @click.stop
                  @keydown.stop
                  @blur.stop="commitNoteRename"
                  @keydown.escape.prevent="abortRename"
                  @keydown.enter="commitNoteRenameOnEnter"
                />
                <div v-else class="group/note min-w-0 max-w-full flex items-center">
                  <PToggleButton
                    :value="note.name"
                    :title="note.name"
                    class="min-w-0 max-w-full shrink gap-1 ps-1.5 pe-0.5"
                    @dblclick="beginRename(note.name)"
                  >
                    <span class="min-w-0 truncate">{{ note.name }}</span>
                  </PToggleButton>
                  <button
                    type="button"
                    class="h-full w-4 shrink-0 cursor-pointer flex items-center justify-center rounded-sm outline-none self-focus-ring"
                    :class="
                      activeNoteName === note.name
                        ? 'opacity-100'
                        : 'opacity-0 group-hover/note:opacity-100 group-focus-within/note:opacity-100 focus-visible:opacity-100'
                    "
                    data-remove-note
                    :data-agent-confirm="t('rightPanel.shared.notes.deleteConfirm')"
                    :title="t('rightPanel.shared.notes.delete')"
                    :aria-label="t('rightPanel.shared.notes.delete')"
                    @click.stop="pendingDeleteNote = note.name"
                  >
                    <ITablerX class="size-3" />
                  </button>
                </div>
              </template>
            </PToggleButtonGroup>

            <span
              v-if="saveState !== 'idle'"
              class="ms-auto self-center text-xs text-foreground-secondary"
            >
              {{ saveLabel }}
            </span>
          </div>
        </PPopconfirm>

        <div class="flex min-h-0 flex-1 flex-col gap-2 p-2">
          <PTextarea
            v-model="noteContentDraft"
            class="min-h-0 flex-1"
            :rows="12"
            :placeholder="t('rightPanel.shared.notes.contentPlaceholder')"
          />
        </div>
      </div>
    </template>

    <template v-else-if="activeTab === 'timeline'">
      <div class="flex min-h-0 flex-1 flex-col">
        <SubagentTimeline
          :session-id="parentId"
          :empty-text="t('rightPanel.subagents.timelineEmpty')"
          @select="handleSelect"
        />
      </div>
    </template>
  </div>
</template>
