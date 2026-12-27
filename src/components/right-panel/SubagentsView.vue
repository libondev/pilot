<script setup lang="ts">
import type { SquadNote } from '../../../shared/chat/chat.js'
import type { PanelTarget } from '../../composables/layout/use-right-panel.js'
import { useMessage } from 'pxd/composables/use-message'
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import ITablerFileText from '~icons/tabler/file-text'
import ITablerPlus from '~icons/tabler/plus'
import ITablerSend from '~icons/tabler/send'
import ITablerTimeline from '~icons/tabler/timeline'
import ITablerX from '~icons/tabler/x'
import { useSquadWorkspace } from '../../composables/chat/use-squad-workspace.js'
import { useSubagents } from '../../composables/chat/use-subagents.js'
import { useInlineRename } from '../../composables/layout/use-inline-rename.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import SubagentHeader from './SubagentHeader.vue'
import SubagentThread from './SubagentThread.vue'
import SubagentTimeline from './SubagentTimeline.vue'

const props = defineProps<{ target: PanelTarget }>()

const { t } = useI18n()

const parentId = computed(() => (props.target.kind === 'subagents' ? props.target.sessionId : ''))
const isSquad = computed(() => props.target.kind === 'subagents' && props.target.squad === true)

const activeTab = shallowRef<'members' | 'notes' | 'timeline'>('timeline')
const selectedId = shallowRef('')
const { items } = useSubagents(() => parentId.value)
const {
  notes,
  saveNote,
  renameNote: renameSavedNote,
  deleteNote,
  postBoard,
} = useSquadWorkspace(
  () => parentId.value,
  () => isSquad.value,
)

const viewValue = computed(() =>
  activeTab.value === 'members' ? selectedId.value : activeTab.value,
)

const handleSelect = (value: string) => {
  if (value === 'notes' || value === 'timeline') {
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
    if (list.some((item) => item.id === selectedId.value)) {
      return
    }

    const next =
      list.find((item) => item.waiting) ?? list.find((item) => item.running) ?? list.at(0)

    selectedId.value = next?.id ?? ''
  },
  { immediate: true },
)

const stop = (id: string) => {
  void electronApi?.chat.abort(id, 'now')
}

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
    ? t('rightPanel.squad.notes.saving')
    : t('rightPanel.squad.notes.saved'),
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

const openNote = (note: SquadNote) => {
  flushContent()
  activeNoteName.value = note.name
  syncedContent.value = note.content
  noteContentDraft.value = note.content
  saveState.value = 'idle'
}

const renameNote = async (oldName: string, next: string) => {
  clearTimeout(contentTimer)
  contentTimer = undefined

  if (notes.value.some((note) => note.name === next)) {
    useMessage(t('rightPanel.squad.notes.exists', { name: next }), { variant: 'error' })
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

  if (!next || next === name) {
    void discardPendingNewNote(name)
  }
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
  useMessage(t('rightPanel.squad.notes.updatedExternally', { name: updated.name }), {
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
  t('rightPanel.squad.notes.deleteDescription', { name: pendingDeleteNote.value }),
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

// Board state
const boardDraft = shallowRef('')
const boardPosting = shallowRef(false)
const boardInputRef = shallowRef<{ focus: () => void }>()

const quickMentionTargets = computed(() => {
  const seen = new Set<string>(['leader'])
  const targets = ['leader']

  for (const item of items.value) {
    if (item.agentId && !seen.has(item.agentId)) {
      seen.add(item.agentId)
      targets.push(item.agentId)
    }
  }

  return targets
})

const insertMention = (target: string) => {
  const token = `@${target} `
  const current = boardDraft.value

  boardDraft.value =
    current && !current.endsWith(' ') ? `${current} ${token}` : `${current}${token}`
  boardInputRef.value?.focus()
}

const handlePostBoard = async () => {
  const body = boardDraft.value.trim()

  if (!body || boardPosting.value) {
    return
  }

  boardPosting.value = true

  try {
    await postBoard(body)
    boardDraft.value = ''
  } catch (cause) {
    useMessage(errorText(cause), { variant: 'error' })
  } finally {
    boardPosting.value = false
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <SubagentHeader
      v-if="isSquad || items.length"
      :items="items"
      :selected-id="viewValue"
      @select="handleSelect"
      @stop="stop"
    >
      <template #extra>
        <PToggleButton value="timeline">
          <ITablerTimeline class="size-em" />
          {{ t('rightPanel.subagents.timeline') }}
        </PToggleButton>
        <PToggleButton v-if="isSquad" value="notes">
          <ITablerFileText class="size-em" />
          {{ t('rightPanel.squad.tabs.notes') }}
        </PToggleButton>
        <span class="h-4 w-px shrink-0 self-center bg-gray-400" />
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

    <template v-else-if="activeTab === 'notes'">
      <div class="flex min-h-0 flex-1 flex-col">
        <PPopconfirm
          trigger-selector="[data-remove-note]"
          :heading="t('rightPanel.squad.notes.delete')"
          :description="deleteDescription"
          :confirm-text="t('rightPanel.squad.notes.deleteConfirm')"
          confirm-variant="error"
          position="bottom-end"
        >
          <div class="flex w-full min-w-0 flex-wrap items-center gap-1 border-b p-2">
            <PButton
              icon-only
              size="xs"
              variant="ghost"
              :title="t('rightPanel.squad.notes.new')"
              :aria-label="t('rightPanel.squad.notes.new')"
              @click="newNote"
            >
              <ITablerPlus />
            </PButton>

            <div
              v-for="note in notes"
              :key="note.name"
              class="group flex max-w-full items-center rounded-sm border"
              :class="
                activeNoteName === note.name
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-transparent hover:bg-background-hover'
              "
            >
              <input
                v-if="renaming === note.name"
                :ref="setRenameInput"
                v-model="renameText"
                spellcheck="false"
                :placeholder="t('rightPanel.squad.notes.namePlaceholder')"
                class="h-7 w-36 min-w-0 appearance-none bg-transparent px-1.5 text-xs outline-none"
                @click.stop
                @keydown.stop
                @blur.stop="commitNoteRename"
                @keydown.escape.prevent="abortRename"
                @keydown.enter.prevent="commitNoteRename"
              />
              <button
                v-else
                type="button"
                class="h-7 min-w-0 cursor-pointer truncate px-1.5 text-xs outline-none self-focus-ring"
                :title="note.name"
                @click="openNote(note)"
                @dblclick="beginRename(note.name)"
              >
                {{ note.name }}
              </button>
              <button
                v-if="renaming !== note.name"
                type="button"
                class="h-7 w-5 shrink-0 cursor-pointer flex items-center justify-center rounded-sm outline-none self-focus-ring"
                :class="
                  activeNoteName === note.name
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                "
                data-remove-note
                :data-agent-confirm="t('rightPanel.squad.notes.deleteConfirm')"
                :title="t('rightPanel.squad.notes.delete')"
                :aria-label="t('rightPanel.squad.notes.delete')"
                @click="pendingDeleteNote = note.name"
              >
                <ITablerX class="size-3" />
              </button>
            </div>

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
            :placeholder="t('rightPanel.squad.notes.contentPlaceholder')"
          />

          <p v-if="!notes.length" class="text-xs text-foreground-secondary">
            {{ t('rightPanel.squad.notes.empty') }}
          </p>
        </div>
      </div>
    </template>

    <template v-else-if="activeTab === 'timeline'">
      <div class="flex min-h-0 flex-1 flex-col">
        <SubagentTimeline
          :session-id="parentId"
          :empty-text="t('rightPanel.subagents.timelineEmpty')"
        />

        <div v-if="isSquad" class="shrink-0 border-t bg-background-100 p-2 flex flex-col gap-1.5">
          <div class="flex flex-wrap items-center gap-1">
            <PButton
              v-for="target in quickMentionTargets"
              :key="target"
              size="xxs"
              variant="ghost"
              class="px-1"
              @click="insertMention(target)"
            >
              @{{ target }}
            </PButton>
          </div>

          <div class="flex items-center gap-1.5">
            <PInput
              ref="boardInputRef"
              v-model="boardDraft"
              class="min-w-0 flex-1"
              :placeholder="t('rightPanel.squad.board.placeholder')"
              @keydown.enter.exact.prevent="handlePostBoard"
            />
            <PButton
              :loading="boardPosting"
              :disabled="!boardDraft.trim()"
              @click="handlePostBoard"
            >
              <ITablerSend class="size-em" />
            </PButton>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
