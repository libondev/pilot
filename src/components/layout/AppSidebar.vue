<script lang="ts" setup>
import type { ChatSessionStatus } from '../../../shared/chat/chat.js'
import { computed, ref, watch } from 'vue'
import {
  deleteChat,
  openChatContainer,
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
import SidebarNodeSuffix from './SidebarNodeSuffix.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const { showArchived, tree } = useSidebarTree()

// `read` maps to no class, so the dot renders nothing while no reply is waiting for the user. The
// weights differ per hue because the palette does not ship every step.
const statusDot: Record<ChatSessionStatus, string> = {
  running: 'bg-blue-600',
  done: 'bg-green-600',
  error: 'bg-red-600',
  interrupted: 'bg-amber-600',
  read: '',
}

const sessionStatus = (value: unknown): ChatSessionStatus => sessionOf(value)?.status ?? 'read'

const activeId = computed(() => {
  const id = (route.params as Record<string, unknown>).id

  return typeof id === 'string' ? id : ''
})

const expandedKeys = ref<string[]>([])
const seenRoots = new Set<string>()

// Only nodes that appeared are opened: a conversation that changes title or starts running must not
// undo a branch the user collapsed.
watch(
  () => tree.value.map((node) => node.value),
  (values) => {
    const fresh = values.filter((value) => !seenRoots.has(value))

    values.forEach((value) => seenRoots.add(value))

    if (fresh.length) {
      expandedKeys.value = [...expandedKeys.value, ...fresh]
    }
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
    const opened = chatSessions.value
      .filter((session) => fresh.has(session.id))
      .map((session) => containerValue(session.containerId))

    if (opened.length) {
      expandedKeys.value = [...new Set([...expandedKeys.value, ...opened])]
    }
  },
)

const missingWorkspace = (value: unknown) => containerOf(value)?.available === false

const onSelect = (value: unknown) => {
  if (typeof value === 'string' && value.startsWith('s:')) {
    void router.push(`/sessions/${value.slice(2)}`)
  }
}

const addContainer = async (kind: 'folder' | 'workspace') => {
  const container = await openChatContainer(kind)

  if (container) {
    expandedKeys.value = [...new Set([...expandedKeys.value, containerValue(container.id)])]
    void router.push({ path: '/', query: { container: container.id } })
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
  <div class="size-full flex flex-col bg-background-200">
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
        size="xxs"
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
        size="xxs"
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
        position="bottom-end"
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
          class="bg-background-200!"
          @update:model-value="onSelect"
        >
          <template #node-icon="{ node, depth, expanded }">
            <template v-if="!depth">
              <ITablerFolderOpen v-if="expanded" />
              <ITablerFolder v-else />
            </template>

            <span
              v-else-if="statusDot[sessionStatus(node.value)]"
              class="size-1.5 shrink-0 rounded-full"
              :class="statusDot[sessionStatus(node.value)]"
              :title="t(`chat.status.${sessionStatus(node.value)}`)"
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
  </div>
</template>
