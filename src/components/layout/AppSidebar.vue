<script lang="ts" setup>
import type { ChatContainer, ChatRunStatus } from '../../../shared/chat/chat.js'
import type { Component } from 'vue'
import { computed, ref, watch } from 'vue'
import ITablerAlertTriangleFilled from '~icons/tabler/alert-triangle-filled'
import ITablerBellRingingFilled from '~icons/tabler/bell-ringing-filled'
import ITablerCircleCheckFilled from '~icons/tabler/circle-check-filled'
import ITablerLoader from '~icons/tabler/loader'
import ITablerPlugConnectedX from '~icons/tabler/plug-connected-x'
import ITablerUsersGroup from '~icons/tabler/users-group'
import { isWorkspaceFile } from '../../../shared/chat/chat.js'
import {
  deleteChat,
  openChatContainer,
  openChatContainerAt,
  removeChatContainer,
  renameChatContainer,
  renameChatSession,
} from '../../composables/chat/conversations.js'
import { chatSessions } from '../../composables/chat/state.js'
import { useInlineRename } from '../../composables/layout/use-inline-rename.js'
import {
  containerOf,
  containerValue,
  sessionOf,
  sessionValue,
  useSidebarTree,
} from '../../composables/layout/use-sidebar-tree.js'
import { electronApi } from '../../ipc/electron-api.js'
import SidebarNodeSuffix from './SidebarNodeSuffix.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const { showArchived, tree } = useSidebarTree()

type SessionStatus = ChatRunStatus | 'running' | 'waiting'

const statusMark: Record<SessionStatus, { icon: Component; class: string }> = {
  waiting: { icon: ITablerBellRingingFilled, class: 'text-amber-700' },
  running: { icon: ITablerLoader, class: 'text-blue-600 motion-safe:animate-spin' },
  done: { icon: ITablerCircleCheckFilled, class: 'text-green-700' },
  error: { icon: ITablerAlertTriangleFilled, class: 'text-red-700' },
  interrupted: { icon: ITablerPlugConnectedX, class: 'text-purple-700' },
}

const sessionStatus = (value: unknown): SessionStatus | null => {
  const session = sessionOf(value)

  if (!session) {
    return null
  }

  if (session.waiting) {
    return 'waiting'
  }

  if (session.running) {
    return 'running'
  }

  return session.unread ? session.runStatus : null
}

const statusMarkOf = (value: unknown) => {
  const status = sessionStatus(value)

  return status ? statusMark[status] : null
}

const statusTitleOf = (value: unknown) => {
  const session = sessionOf(value)

  if (!session) {
    return ''
  }

  // The pause names itself: "waiting for you" alone does not say what for
  if (session.waiting) {
    return t(`chat.status.waiting.${session.waiting}`)
  }

  const status = sessionStatus(value)

  return status ? t(`chat.status.${status}`) : ''
}

const activeId = computed(() => {
  const id = (route.params as Record<string, unknown>).id

  return typeof id === 'string' ? id : ''
})

const expandedKeys = ref<string[]>([])
const seenRoots = new Set<string>()

const expand = (keys: readonly string[]) => {
  if (keys.length) {
    expandedKeys.value = [...new Set([...expandedKeys.value, ...keys])]
  }
}

// A conversation that changes title or starts running must not undo a branch the user collapsed.
watch(
  () => tree.value.map((node) => node.value),
  (values) => {
    const fresh = values.filter((value) => !seenRoots.has(value))

    values.forEach((value) => seenRoots.add(value))
    expand(fresh)
  },
  { immediate: true },
)

watch(
  () => chatSessions.value.map((session) => session.id),
  (ids, previous) => {
    if (!previous) {
      return
    }

    const fresh = new Set(ids.filter((id) => !previous.includes(id)))

    expand(
      chatSessions.value
        .filter((session) => fresh.has(session.id))
        .map((session) => containerValue(session.containerId)),
    )
  },
)

const missingWorkspace = (value: unknown) => containerOf(value)?.available === false

const containerKindOf = (value: unknown) => containerOf(value)?.kind ?? null

const onSelect = (value: unknown) => {
  if (typeof value === 'string' && value.startsWith('s:')) {
    void router.push(`/sessions/${value.slice(2)}`)
  }
}

const revealContainer = (container: ChatContainer) => {
  expandedKeys.value = [...new Set([...expandedKeys.value, containerValue(container.id)])]
  void router.push({ path: '/', query: { container: container.id } })
}

const addContainer = async (kind: 'folder' | 'workspace') => {
  const container = await openChatContainer(kind)

  if (container) {
    revealContainer(container)
  }
}

// A depth rather than a flag: every child the pointer crosses sends its own enter and leave.
const dragDepth = ref(0)
const dragActive = computed(() => dragDepth.value > 0)

const isFileDrag = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true

const onDragEnter = (event: DragEvent) => {
  if (!isFileDrag(event)) {
    return
  }

  event.preventDefault()
  dragDepth.value += 1
}

const onDragOver = (event: DragEvent) => {
  if (!isFileDrag(event)) {
    return
  }

  // A drop only fires over a target that cancelled the drag
  event.preventDefault()

  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
}

const onDragLeave = (event: DragEvent) => {
  if (isFileDrag(event)) {
    dragDepth.value = Math.max(0, dragDepth.value - 1)
  }
}

// Only a folder or a workspace file is handed over: the main process would refuse the rest one by one.
const droppedPaths = (event: DragEvent) =>
  Array.from(event.dataTransfer?.items ?? []).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null

    if (!file) {
      return []
    }

    const path = electronApi?.getPathForFile(file) ?? ''
    // A folder arrives as an entry with no type; a file has to be named as a workspace
    const folder = item.webkitGetAsEntry()?.isDirectory === true

    return path && (folder || isWorkspaceFile(file.name)) ? [path] : []
  })

const onDrop = async (event: DragEvent) => {
  dragDepth.value = 0

  if (!isFileDrag(event)) {
    return
  }

  event.preventDefault()

  let opened: ChatContainer | null = null

  for (const path of droppedPaths(event)) {
    const container = await openChatContainerAt(path)
    opened ??= container
  }

  if (opened) {
    revealContainer(opened)
  }
}

// The one popover covers every row, so the row under it is tracked here: `confirm` carries no target.
type RemovingTarget = { kind: 'workspace' | 'session'; id: string }

// Kept past close: the popover still renders this copy through its leave transition, where a null
// target would fall back to the workspace wording mid-animation.
const removing = ref<RemovingTarget | null>(null)

const confirmOpen = ref(false)

const confirmingValue = computed(() => {
  if (!confirmOpen.value || !removing.value) {
    return ''
  }

  return removing.value.kind === 'session'
    ? sessionValue(removing.value.id)
    : containerValue(removing.value.id)
})

const confirmRemove = async () => {
  const target = removing.value

  if (!target) {
    return
  }

  if (target.kind === 'workspace') {
    void removeChatContainer(target.id)
    return
  }

  await deleteChat(target.id)

  // The window may still be showing the conversation that just went away
  if (activeId.value === target.id) {
    void router.push('/')
  }
}

const { renaming, renameText, renameInput, beginRename, commitRename } = useInlineRename({
  nameOf: (value) => containerOf(value)?.name ?? sessionOf(value)?.title ?? '',
  commit: (value, next) => {
    const container = containerOf(value)
    const session = sessionOf(value)

    if (container) {
      void renameChatContainer(container.id, next)
    } else if (session) {
      void renameChatSession(session.id, next)
    }
  },
})
</script>

<template>
  <div
    class="relative size-full flex flex-col bg-background-200"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div class="border-b p-2">
      <PLinkButton full-width variant="ghost" :text="t('chat.newChat')" href="/">
        <template #prefix>
          <ITablerPlusFilled />
        </template>
      </PLinkButton>
    </div>

    <div class="flex items-center gap-0.5 px-2 pbs-2">
      <span class="text-[13px] flex-1 text-foreground-secondary">{{ $t('chat.workspace') }}</span>

      <PButton
        icon-only
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :title="t('chat.importWorkspaceFile')"
        :aria-label="t('chat.importWorkspaceFile')"
        @click="addContainer('workspace')"
      >
        <ITablerFileCode />
      </PButton>

      <PButton
        icon-only
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :title="t('chat.createWorkspace')"
        :aria-label="t('chat.createWorkspace')"
        @click="addContainer('folder')"
      >
        <ITablerFolderPlus />
      </PButton>

      <PToggleButton
        icon-only
        size="xs"
        variant="ghost"
        data-press-ok
        v-model="showArchived"
        :class="{ 'text-gray-900': !showArchived }"
        :aria-pressed="showArchived"
        :aria-label="t('chat.showArchived')"
        :title="t('chat.showArchived')"
      >
        <ITablerArchive />
      </PToggleButton>
    </div>

    <PScrollable class="flex-1 min-h-0" content-class="p-2" fader-direction="vertical">
      <PConfirmPopover
        trigger-selector="[data-remove-workspace], [data-remove-session]"
        class="w-full"
        :heading="removing?.kind === 'session' ? t('chat.deleteChat') : t('chat.removeWorkspace')"
        :description="
          removing?.kind === 'session'
            ? t('chat.deleteChatDescription')
            : t('chat.removeWorkspaceHint')
        "
        :confirm-text="
          removing?.kind === 'session' ? t('chat.deleteChat') : t('chat.removeWorkspace')
        "
        :cancel-text="t('chat.cancel')"
        confirm-variant="error"
        position="bottom"
        @confirm="confirmRemove"
        @update:model-value="confirmOpen = $event"
      >
        <PTree
          v-model:expanded-keys="expandedKeys"
          :data="tree"
          :model-value="activeId ? sessionValue(activeId) : null"
          :indent="0"
          expand-only
          item-class="group"
          :show-switcher="false"
          :show-checkbox="false"
          @update:model-value="onSelect"
        >
          <template #node-icon="{ node, depth, expanded }">
            <template v-if="!depth">
              <ITablerUsersGroup class="mbs-0.5" v-if="containerKindOf(node.value) === 'group'" />
              <template v-else-if="containerKindOf(node.value) === 'workspace'">
                <ITablerStackPlus v-if="expanded" class="mbs-0.5" />
                <ITablerStackMinus v-else class="mbs-0.5" />
              </template>
              <template v-else>
                <ITablerFolderOpen class="mbs-0.5" v-if="expanded" />
                <ITablerFolder class="mbs-0.5" v-else />
              </template>
            </template>

            <component
              v-else-if="statusMarkOf(node.value)"
              :is="statusMarkOf(node.value)?.icon"
              :class="statusMarkOf(node.value)?.class"
              :title="statusTitleOf(node.value)"
            />
          </template>

          <template #node-content="{ node }">
            <input
              v-if="renaming && node.value === renaming"
              ref="renameInput"
              v-model="renameText"
              spellcheck="false"
              class="appearance-none outline-none"
              @click.stop
              @keydown.stop.escape="renaming = ''"
              @change="commitRename"
              @blur="renaming = ''"
            />
            <PScrollText
              v-else
              :text="node.label"
              :class="{ 'opacity-50': missingWorkspace(node.value) }"
              :title="missingWorkspace(node.value) ? t('chat.workspaceMissing') : undefined"
            />
          </template>

          <template #node-suffix="{ node }">
            <SidebarNodeSuffix
              :node="node"
              :archived-view="showArchived"
              :confirming="node.value === confirmingValue"
              @remove-workspace="removing = { kind: 'workspace', id: $event }"
              @remove-session="removing = { kind: 'session', id: $event }"
              @rename="beginRename"
            />
          </template>

          <template #empty>{{ t('chat.noSessions') }}</template>
        </PTree>
      </PConfirmPopover>
    </PScrollable>

    <div
      v-if="dragActive"
      class="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-primary bg-background-200/95 p-3 text-center text-[13px] text-foreground-secondary"
    >
      {{ t('chat.dropWorkspace') }}
    </div>
  </div>
</template>
