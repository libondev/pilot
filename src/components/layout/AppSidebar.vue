<script lang="ts" setup>
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type { Connection } from '../../../shared/workspace/connections.js'
import type { ListOptionEntry } from 'pxd'
import PPopover from 'pxd/components/popover'
import { useMessage } from 'pxd/composables/use-message'
import { computed, defineAsyncComponent, markRaw, shallowRef, watch } from 'vue'
import ITablerArchive from '~icons/tabler/archive'
import ITablerArchiveOff from '~icons/tabler/archive-off'
import ITablerBrandGithub from '~icons/tabler/brand-github'
import ITablerChartBar from '~icons/tabler/chart-bar'
import ITablerFileCode from '~icons/tabler/file-code'
import ITablerFolder from '~icons/tabler/folder'
import ITablerFolderMinus from '~icons/tabler/folder-minus'
import ITablerFolderPlus from '~icons/tabler/folder-plus'
import ITablerPencil from '~icons/tabler/pencil'
import ITablerPin from '~icons/tabler/pin'
import ITablerPinnedOff from '~icons/tabler/pinned-off'
import ITablerPlayerStop from '~icons/tabler/player-stop'
import ITablerPlugOff from '~icons/tabler/plug-off'
import ITablerPlus from '~icons/tabler/plus'
import ITablerPlusFilled from '~icons/tabler/plus-filled'
import ITablerPower from '~icons/tabler/power'
import ITablerSettings from '~icons/tabler/settings'
import ITablerTerminal2 from '~icons/tabler/terminal-2'
import ITablerTrash from '~icons/tabler/trash'
import ITablerUsersGroup from '~icons/tabler/users-group'
import { isWorkspaceFile } from '../../../shared/chat/chat.js'
import { workspaceRootLabel } from '../../../shared/chat/workspace-labels.js'
import { isLocalConnectionId } from '../../../shared/workspace/connections.js'
import {
  addChatContainerRoot,
  deleteChat,
  openChatContainer,
  openChatContainerAt,
  removeChatContainer,
  removeChatContainerRoot,
  renameChatContainer,
  renameChatSession,
  setChatArchived,
} from '../../composables/chat/conversations.js'
import { chatSessions } from '../../composables/chat/state.js'
import { useNewChatPath } from '../../composables/chat/use-new-chat.js'
import { useInlineRename } from '../../composables/layout/use-inline-rename.js'
import { useSessionStatus } from '../../composables/layout/use-session-status.js'
import {
  containerOf,
  containerValue,
  isPinned,
  pinToTop,
  sessionOf,
  sessionValue,
  togglePinned,
  useSidebarTree,
} from '../../composables/layout/use-sidebar-tree.js'
import { useConnectionActions } from '../../composables/use-connection-actions.js'
import {
  connectionDisplayName,
  isRemoteContainer,
  useConnectionDisplay,
} from '../../composables/use-connection-display.js'
import {
  connectionOverviewOf,
  ensureOverview,
  loadWslDistros,
  wslDistros,
} from '../../composables/use-connections.js'
import { useFileDrop } from '../../composables/use-file-drop.js'
import { usePanesContext } from '../../contexts/panes.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi } from '../../ipc/electron-api.js'
import SidebarNodeSuffix from './SidebarNodeSuffix.vue'

const ConnectionActionDialog = defineAsyncComponent(
  () => import('../connection/ConnectionActionDialog.vue'),
)
const CodespaceFolderDialog = defineAsyncComponent(() => import('./CodespaceFolderDialog.vue'))
const SshFolderDialog = defineAsyncComponent(() => import('./SshFolderDialog.vue'))
const WslFolderDialog = defineAsyncComponent(() => import('./WslFolderDialog.vue'))

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const newChatPath = useNewChatPath()
const { panel } = usePanesContext()
const openUsage = () => panel.open({ kind: 'usage' })
const showMessage = useMessage
const { disconnectOrConfirm, startCodespace } = useConnectionActions()
const connectionDialogOpen = shallowRef(false)
const connectionDialogAction = shallowRef<'stop-codespace' | 'disconnect'>('stop-codespace')
const connectionDialogId = shallowRef('')
const connectionDialogName = shallowRef('')

const openConnectionDialog = (action: 'stop-codespace' | 'disconnect', connection: Connection) => {
  connectionDialogAction.value = action
  connectionDialogId.value = connection.id
  connectionDialogName.value = connectionDisplayName(connection)
  connectionDialogOpen.value = true
}

const { showArchived, tree, expandedKeys, expandContainers, holdOrder, releaseOrder } =
  useSidebarTree()

const { markOf, labelOf } = useSessionStatus()

const statusMarkOf = (value: unknown) => markOf(sessionOf(value))
const statusTitleOf = (value: unknown) => labelOf(sessionOf(value))

const activeId = computed(() => {
  const id = (route.params as Record<string, unknown>).id

  return typeof id === 'string' ? id : ''
})

const seenRoots = new Set<string>()

// A conversation that changes title or starts running must not undo a branch the user collapsed.
watch(
  () => tree.value.map((node) => node.value),
  (values) => {
    const fresh = values.filter((value) => !seenRoots.has(value))

    values.forEach((value) => seenRoots.add(value))
    expandContainers(fresh)
  },
  { immediate: true },
)

watch(
  () => chatSessions.value.map((session) => session.id),
  (ids, previous) => {
    if (!previous) {
      return
    }

    const seen = new Set(previous)
    const fresh = new Set(ids.filter((id) => !seen.has(id)))

    expandContainers(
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
  expandContainers([containerValue(container.id)])
  void router.push({ path: '/', query: { container: container.id } })
}

const addContainer = async (kind: 'folder' | 'workspace') => {
  const container = await openChatContainer(kind)

  if (container) {
    revealContainer(container)
  }
}

const { remoteWorkspaceTitle } = useConnectionDisplay()

const preloadWslDistros = () => {
  void loadWslDistros()
}

const addOptions = computed<ListOptionEntry[]>(() => {
  const options: ListOptionEntry[] = [
    { label: t('chat.openFolder'), value: 'folder', icon: markRaw(ITablerFolderPlus) },
  ]

  if (wslDistros.value?.available) {
    options.push({
      label: t('chat.openWslFolder'),
      value: 'wsl',
      icon: markRaw(ITablerTerminal2),
    })
  }

  options.push({
    label: t('chat.openSshFolder'),
    value: 'ssh',
    icon: markRaw(ITablerTerminal2),
  })

  options.push({
    label: t('chat.openCodespace'),
    value: 'codespace',
    icon: markRaw(ITablerBrandGithub),
  })

  options.push({
    label: t('chat.importWorkspaceFile'),
    value: 'workspace',
    icon: markRaw(ITablerFileCode),
  })

  return options
})

const wslDialogOpen = shallowRef(false)
const wslDialogContainerId = shallowRef('')
const wslDialogDistro = shallowRef('')

const sshDialogOpen = shallowRef(false)
const sshDialogContainerId = shallowRef('')
const sshDialogConnectionId = shallowRef('')

const codespaceDialogOpen = shallowRef(false)
const codespaceDialogContainerId = shallowRef('')
const codespaceDialogConnectionId = shallowRef('')

const openRemoteDialog = async (kind: 'wsl' | 'ssh' | 'codespace', target?: ChatContainer) => {
  if (!target) {
    return { containerId: '', connectionId: '', distro: '' }
  }

  const root = target.roots[0]

  if (!root) {
    return null
  }

  const overview = await ensureOverview(root.connectionId)

  if (!overview || overview.connection.kind !== kind) {
    return null
  }

  return {
    containerId: target.id,
    connectionId: overview.connection.id,
    distro: overview.connection.kind === 'wsl' ? overview.connection.distro : '',
  }
}

const openCodespaceDialog = async (target?: ChatContainer) => {
  const state = await openRemoteDialog('codespace', target)

  if (!state) {
    return
  }

  codespaceDialogContainerId.value = state.containerId
  codespaceDialogConnectionId.value = state.connectionId
  codespaceDialogOpen.value = true
}

const openSshDialog = async (target?: ChatContainer) => {
  const state = await openRemoteDialog('ssh', target)

  if (!state) {
    return
  }

  sshDialogContainerId.value = state.containerId
  sshDialogConnectionId.value = state.connectionId
  sshDialogOpen.value = true
}

const openWslDialog = async (target?: ChatContainer) => {
  const state = await openRemoteDialog('wsl', target)

  if (!state) {
    return
  }

  wslDialogContainerId.value = state.containerId
  wslDialogDistro.value = state.distro
  wslDialogOpen.value = true
}

const onAddAction = (value: unknown) => {
  if (value === 'folder' || value === 'workspace') {
    void addContainer(value)
    return
  }

  if (value === 'wsl') {
    void openWslDialog()
    return
  }

  if (value === 'ssh') {
    void openSshDialog()
    return
  }

  if (value === 'codespace') {
    void openCodespaceDialog()
  }
}

const openRemoteAddDialog = async (container: ChatContainer) => {
  const root = container.roots[0]

  if (!root) {
    return
  }

  const overview = await ensureOverview(root.connectionId)

  if (!overview) {
    return
  }

  if (overview.connection.kind === 'wsl') {
    await openWslDialog(container)
  } else if (overview.connection.kind === 'ssh') {
    await openSshDialog(container)
  } else if (overview.connection.kind === 'codespace') {
    await openCodespaceDialog(container)
  }
}

const onWslOpened = (container: ChatContainer) => {
  revealContainer(container)
}

const onWslAdded = (container: ChatContainer) => {
  expandContainers([containerValue(container.id)])
}

const isRemoteContainerOf = (value: unknown) => {
  const container = containerOf(value)

  return container ? isRemoteContainer(container) : false
}

const nodeTitleOf = (value: unknown) => {
  const container = containerOf(value)

  if (container && container.kind !== 'default' && container.kind !== 'group') {
    const title = remoteWorkspaceTitle(container)

    if (title) {
      return title
    }
  }

  return missingWorkspace(value) ? t('chat.workspaceMissing') : undefined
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

const { dragActive, onDragEnter, onDragOver, onDragLeave, onDrop } = useFileDrop({
  onDrop: async (event) => {
    let opened: ChatContainer | null = null

    for (const path of droppedPaths(event)) {
      const container = await openChatContainerAt(path)
      opened ??= container
    }

    if (opened) {
      revealContainer(opened)
    }
  },
})

type RemovingTarget = { kind: 'workspace' | 'session'; id: string }

const removeTarget = async (target: RemovingTarget) => {
  if (target.kind === 'workspace') {
    void removeChatContainer(target.id)
    return
  }

  await deleteChat(target.id)

  // The window may still be showing the conversation that just went away
  if (activeId.value === target.id) {
    void router.push(newChatPath.value)
  }
}

const { renaming, renameText, renameInput, beginRename, cancelRename, commitRename } =
  useInlineRename({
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

// A row menu opens at the pointer, so it is a manual popover rather than one trigger per row.
const menu = shallowRef<InstanceType<typeof PPopover>>()
const menuTarget = shallowRef('')
const menuStep = shallowRef<'actions' | 'confirm'>('actions')
const menuRemoval = shallowRef<RemovingTarget | null>(null)
const menuRoot = shallowRef<{ containerId: string; index: number; name: string } | null>(null)

const menuSession = computed(() => sessionOf(menuTarget.value))
const menuContainer = computed(() => containerOf(menuTarget.value))

const rootLabel = workspaceRootLabel

const menuOptions = computed<ListOptionEntry[]>(() => {
  const session = menuSession.value
  const container = menuContainer.value

  if (session) {
    return [
      { label: t('chat.renameChat'), value: 'rename', icon: markRaw(ITablerPencil) },
      {
        label: session.archived ? t('chat.unarchive') : t('chat.archive'),
        value: 'archive',
        icon: markRaw(session.archived ? ITablerArchiveOff : ITablerArchive),
      },
      {
        label: t('chat.deleteChat'),
        value: 'delete',
        icon: markRaw(ITablerTrash),
        variant: 'error',
      },
    ]
  }

  if (!container || showArchived.value) {
    return []
  }

  const entries: ListOptionEntry[] = [
    { label: t('chat.newSession'), value: 'new-session', icon: markRaw(ITablerPlusFilled) },
  ]

  if (container.kind !== 'default') {
    const pinned = isPinned(container.id)

    if (pinned) {
      entries.push({
        label: t('chat.repinWorkspace'),
        value: 'repin',
        icon: markRaw(ITablerPin),
      })
    }

    entries.push({
      label: pinned ? t('chat.unpinWorkspace') : t('chat.pinWorkspace'),
      value: 'pin',
      icon: markRaw(pinned ? ITablerPinnedOff : ITablerPin),
    })

    const remoteRoot = container.roots.find((root) => !isLocalConnectionId(root.connectionId))
    const remoteOverview = remoteRoot ? connectionOverviewOf(remoteRoot.connectionId) : undefined
    const remoteConnection = remoteOverview?.connection

    if (remoteConnection?.kind !== 'codespace') {
      entries.push({
        label: t('chat.addWorkspaceRoot'),
        value: 'add-root',
        icon: markRaw(ITablerFolderPlus),
      })
    }

    if (container.roots.length > 1) {
      entries.push(
        ...container.roots.map((root, index) => ({
          label: t('chat.removeWorkspaceRoot', { name: rootLabel(root) }),
          value: `root:${index}`,
          icon: markRaw(ITablerFolderMinus),
        })),
      )
    }

    if (remoteConnection && remoteOverview) {
      if (remoteConnection.kind === 'codespace') {
        const stopped =
          remoteOverview.state.state === 'unavailable' &&
          remoteOverview.state.reason === 'codespace_stopped'

        entries.push(
          stopped
            ? {
                label: t('chat.codespace.start'),
                value: 'start-codespace',
                icon: markRaw(ITablerPower),
              }
            : {
                label: t('chat.connection.stopCodespace'),
                value: 'stop-codespace',
                icon: markRaw(ITablerPlayerStop),
                variant: 'warning',
              },
        )
      } else if (remoteOverview.state.state !== 'disconnected') {
        entries.push({
          label: t('chat.connection.disconnect'),
          value: 'disconnect',
          icon: markRaw(ITablerPlugOff),
          variant: 'warning',
        })
      }
    }

    entries.push(
      { label: t('chat.renameWorkspace'), value: 'rename', icon: markRaw(ITablerPencil) },
      {
        label: t('chat.removeWorkspace'),
        value: 'remove',
        icon: markRaw(ITablerTrash),
        variant: 'error',
      },
    )
  }

  return entries
})

const menuConfirmText = computed(() => {
  const root = menuRoot.value

  if (root) {
    return {
      heading: t('chat.removeWorkspaceRootTitle', { name: root.name }),
      description: t('chat.removeWorkspaceRootHint'),
      confirm: t('chat.removeWorkspaceRootConfirm'),
    }
  }

  if (menuRemoval.value?.kind === 'session') {
    return {
      heading: t('chat.deleteChat'),
      description: t('chat.deleteChatDescription'),
      confirm: t('chat.deleteChat'),
    }
  }

  return {
    heading: t('chat.removeWorkspace'),
    description: t('chat.removeWorkspaceHint'),
    confirm: t('chat.removeWorkspace'),
  }
})

const openMenu = (detail: { value: string | number }, event: MouseEvent) => {
  menuTarget.value = typeof detail.value === 'string' ? detail.value : ''
  menuStep.value = 'actions'
  menuRemoval.value = null
  menuRoot.value = null

  if (!menuSession.value && !menuContainer.value) {
    return
  }

  event.preventDefault()

  if (!menuOptions.value.length) {
    return
  }

  void menu.value?.show({ x: event.clientX, y: event.clientY })
}

const rootOfAction = (value: unknown) =>
  typeof value === 'string' && value.startsWith('root:')
    ? Number(value.slice('root:'.length))
    : null

const runMenuAction = (value: unknown) => {
  const target = menuTarget.value
  const session = sessionOf(target)
  const container = containerOf(target)

  if (value === 'add-root' && container) {
    void menu.value?.hide()
    const root = container.roots[0]

    if (root && !isLocalConnectionId(root.connectionId)) {
      void openRemoteAddDialog(container)
    } else {
      void addChatContainerRoot(container.id)
    }

    return
  }

  const rootIndex = rootOfAction(value)

  if (rootIndex !== null && container) {
    const root = container.roots[rootIndex]

    if (root) {
      menuRoot.value = { containerId: container.id, index: rootIndex, name: rootLabel(root) }
      menuStep.value = 'confirm'
    }

    return
  }

  if (value === 'delete' && session) {
    menuRemoval.value = { kind: 'session', id: session.id }
    menuStep.value = 'confirm'
    return
  }

  if (
    (value === 'stop-codespace' || value === 'start-codespace' || value === 'disconnect') &&
    container
  ) {
    void menu.value?.hide()
    const remoteRoot = container.roots.find((root) => !isLocalConnectionId(root.connectionId))
    const connection = remoteRoot
      ? connectionOverviewOf(remoteRoot.connectionId)?.connection
      : undefined

    if (!connection) {
      return
    }

    if (value === 'stop-codespace') {
      openConnectionDialog('stop-codespace', connection)
      return
    }

    if (value === 'start-codespace') {
      void startCodespace(connection).catch((cause) => {
        showMessage(errorText(cause), { variant: 'error' })
      })
      return
    }

    void disconnectOrConfirm(connection, () => openConnectionDialog('disconnect', connection))
    return
  }

  if (value === 'remove' && container) {
    menuRemoval.value = { kind: 'workspace', id: container.id }
    menuStep.value = 'confirm'
    return
  }

  void menu.value?.hide()

  if (value === 'rename') {
    beginRename(target)
    return
  }

  if (value === 'archive' && session) {
    void setChatArchived(session.id, !session.archived)
    return
  }

  if (value === 'new-session' && container) {
    void router.push({ path: '/', query: { container: container.id } })
    return
  }

  if (value === 'repin' && container) {
    pinToTop(container.id)
    return
  }

  if (value === 'pin' && container) {
    togglePinned(container.id)
  }
}

const confirmMenu = () => {
  const root = menuRoot.value

  if (root) {
    void menu.value?.hide()
    void removeChatContainerRoot(root.containerId, root.index)
    return
  }

  const target = menuRemoval.value

  if (!target) {
    return
  }

  void menu.value?.hide()
  void removeTarget(target)
}
</script>

<template>
  <div
    class="relative size-full flex flex-col"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div class="px-2 pbs-2 flex flex-col gap-1">
      <PLinkButton
        full-width
        variant="ghost"
        data-press-ok
        :text="t('chat.newChat')"
        :href="newChatPath"
      >
        <template #prefix>
          <ITablerPlusFilled />
        </template>
      </PLinkButton>

      <PButton
        full-width
        align="left"
        variant="ghost"
        data-press-ok
        :aria-label="t('chat.usage')"
        @click="openUsage()"
      >
        <template #prefix>
          <ITablerChartBar />
        </template>
        {{ t('chat.usage') }}
      </PButton>

      <PLinkButton
        full-width
        variant="ghost"
        data-press-ok
        href="/settings"
        :text="t('sidebar.settings')"
      >
        <template #prefix>
          <ITablerSettings />
        </template>
      </PLinkButton>
    </div>

    <div class="flex items-center gap-0.5 px-2">
      <span class="text-[13px] flex-1 text-foreground-secondary">{{ $t('chat.workspace') }}</span>

      <PDropdown
        :options="addOptions"
        position="bottom-start"
        @show="preloadWslDistros"
        @change="onAddAction"
      >
        <PButton
          icon-only
          size="xs"
          variant="ghost"
          :title="t('chat.addWorkspace')"
          :aria-label="t('chat.addWorkspace')"
          @pointerenter="preloadWslDistros"
        >
          <ITablerPlus />
        </PButton>
      </PDropdown>

      <PToggleButton
        icon-only
        size="xs"
        variant="ghost"
        data-press-ok
        v-model="showArchived"
        :aria-pressed="showArchived"
        :aria-label="t('chat.showArchived')"
        :title="t('chat.showArchived')"
      >
        <ITablerArchive />
      </PToggleButton>
    </div>

    <PScrollArea
      class="flex-1 min-h-0"
      content-class="px-2 pbe-2"
      fader-direction="vertical"
      @scroll="menu?.hide()"
      @pointerenter="holdOrder"
      @pointerleave="releaseOrder"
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
        @node-contextmenu="openMenu"
      >
        <template #node-icon="{ node, depth, expanded }">
          <template v-if="!depth">
            <template v-if="containerKindOf(node.value) === 'group'">
              <ITablerUsersGroup class="mbs-0.5" />
            </template>
            <template v-else-if="isRemoteContainerOf(node.value)">
              <ITablerTerminal2 class="-mbs-px" />
            </template>
            <template v-else-if="containerKindOf(node.value) === 'workspace'">
              <ITablerStackPlus v-if="expanded" class="mbs-px" />
              <ITablerStackMinus v-else class="mbs-px" />
            </template>
            <template v-else>
              <ITablerFolderOpen v-if="expanded" class="mbs-0.5" />
              <ITablerFolder v-else class="mbs-0.5" />
            </template>
          </template>

          <component
            v-else-if="statusMarkOf(node.value)"
            :is="statusMarkOf(node.value)?.icon"
            :class="statusMarkOf(node.value)?.class"
            :title="statusTitleOf(node.value)"
            class="size-em mbs-px"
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
            @keydown.stop
            @blur.stop="commitRename"
            @keydown.escape.prevent="cancelRename"
            @keydown.enter.prevent="commitRename"
          />
          <PScrollText
            v-else
            :text="node.label"
            :class="{ 'opacity-50': missingWorkspace(node.value) }"
            :title="nodeTitleOf(node.value)"
          />
        </template>

        <template #node-suffix="{ node }">
          <SidebarNodeSuffix :node="node" :archived-view="showArchived" @rename="beginRename" />
        </template>

        <template #empty>{{ t('chat.noSessions') }}</template>
      </PTree>
    </PScrollArea>

    <PPopover
      ref="menu"
      trigger="manual"
      position="bottom-start"
      :return-focus-on-deactivate="false"
      :agent="false"
      content-class="bg-background-100 shadow-border-menu rounded-xl"
      @outside-click="menu?.hide()"
      @escape="menu?.hide()"
    >
      <template #content>
        <div v-if="menuStep === 'confirm'" class="p-2 w-56 flex flex-col gap-1">
          <p class="m-0 text-sm font-medium ps-1">{{ menuConfirmText.heading }}</p>

          <p class="m-0 text-xs text-foreground-secondary ps-1">
            {{ menuConfirmText.description }}
          </p>

          <div class="flex justify-end gap-2 mbs-1">
            <PButton variant="ghost" @click="menuStep = 'actions'">
              {{ t('chat.cancel') }}
            </PButton>

            <PButton :variant="menuRoot ? 'default' : 'error'" @click="confirmMenu">
              {{ menuConfirmText.confirm }}
            </PButton>
          </div>
        </div>

        <PList v-else class="sm:w-56" :options="menuOptions" @update:model-value="runMenuAction" />
      </template>
    </PPopover>

    <WslFolderDialog
      v-if="wslDialogOpen"
      v-model="wslDialogOpen"
      :container-id="wslDialogContainerId || undefined"
      :distro="wslDialogDistro || undefined"
      @opened="onWslOpened"
      @added="onWslAdded"
    />

    <SshFolderDialog
      v-if="sshDialogOpen"
      v-model="sshDialogOpen"
      :container-id="sshDialogContainerId || undefined"
      :connection-id="sshDialogConnectionId || undefined"
      @opened="onWslOpened"
      @added="onWslAdded"
    />

    <CodespaceFolderDialog
      v-if="codespaceDialogOpen"
      v-model="codespaceDialogOpen"
      :container-id="codespaceDialogContainerId || undefined"
      :connection-id="codespaceDialogConnectionId || undefined"
      @opened="onWslOpened"
      @added="onWslAdded"
    />

    <ConnectionActionDialog
      v-if="connectionDialogOpen"
      v-model="connectionDialogOpen"
      :action="connectionDialogAction"
      :connection-id="connectionDialogId"
      :name="connectionDialogName"
    />

    <div
      v-if="dragActive"
      class="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-primary bg-background-200/95 p-3 text-center text-[13px] text-foreground-secondary"
    >
      {{ t('chat.dropWorkspace') }}
    </div>
  </div>
</template>
