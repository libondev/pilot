<script lang="ts" setup>
import type { ChatContainer, ChatRunStatus } from '../../../shared/chat/chat.js'
import type { Component } from 'vue'
import { computed, ref, watch } from 'vue'
import ITablerAlertTriangleFilled from '~icons/tabler/alert-triangle-filled'
import ITablerBellRingingFilled from '~icons/tabler/bell-ringing-filled'
import ITablerCircleCheckFilled from '~icons/tabler/circle-check-filled'
import ITablerLoader from '~icons/tabler/loader'
import ITablerPlugConnectedX from '~icons/tabler/plug-connected-x'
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
  waiting: { icon: ITablerBellRingingFilled, class: 'text-amber-600' },
  running: { icon: ITablerLoader, class: 'text-blue-600 motion-safe:animate-spin' },
  done: { icon: ITablerCircleCheckFilled, class: 'text-green-600' },
  error: { icon: ITablerAlertTriangleFilled, class: 'text-red-600' },
  interrupted: { icon: ITablerPlugConnectedX, class: 'text-red-600' },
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

// Only nodes that appeared are opened: a conversation that changes title or starts running must not
// undo a branch the user collapsed.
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

// Drops are taken by the sidebar alone, so nothing else in the window has a drop target. A depth
// rather than a flag: every child the pointer crosses sends its own enter and leave.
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

// The path decides what a drop becomes, but only a folder or a workspace file is worth handing over:
// the list may hold dozens of entries, and the main process would refuse the rest one by one.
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

// The one confirmation popover covers every row, so the row under it is tracked here rather than
// inside the row: `confirm` carries no target of its own. Workspaces and sessions share the
// popover, so the copy switches on which kind of row the click came from.
type RemovingTarget = { kind: 'workspace' | 'session'; id: string }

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
  removing.value = null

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

// The rename box replaces one row's label; the tree owns what a row is called and how a rename lands.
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
        icon
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :title="t('chat.createWorkspace')"
        :aria-label="t('chat.createWorkspace')"
        @click="addContainer('folder')"
      >
        <ITablerFolderPlus />
      </PButton>

      <PButton
        icon
        size="xs"
        variant="ghost"
        class="text-gray-900"
        :title="t('chat.importWorkspaceFile')"
        :aria-label="t('chat.importWorkspaceFile')"
        @click="addContainer('workspace')"
      >
        <ITablerFileCode />
      </PButton>

      <PToggleButton
        icon
        size="xs"
        variant="ghost"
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
        :title="removing?.kind === 'session' ? t('chat.deleteChat') : t('chat.removeWorkspace')"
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
        @cancel="removing = null"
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
              <ITablerFolderOpen v-if="expanded" />
              <ITablerFolder v-else />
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
              class="text-sm"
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
