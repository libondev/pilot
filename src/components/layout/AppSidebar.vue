<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import {
  containerOf,
  containerValue,
  sessionValue,
  useSidebarTree,
} from '../../composables/layout/use-sidebar-tree.js'
import { chatSessions, openChatContainer, removeChatContainer } from '../../composables/use-chat.js'
import SidebarNodeSuffix from './SidebarNodeSuffix.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const { showArchived, tree } = useSidebarTree()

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
// inside the row: `confirm` carries no target of its own.
const removing = ref('')

const confirmRemove = () => {
  const id = removing.value
  removing.value = ''
  void removeChatContainer(id)
}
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
        trigger-selector="[data-remove-workspace]"
        class="w-full"
        :title="t('chat.removeWorkspace')"
        :description="t('chat.removeWorkspaceHint')"
        :confirm-text="t('chat.removeWorkspace')"
        :cancel-text="t('chat.cancel')"
        confirm-variant="error"
        position="bottom-end"
        @confirm="confirmRemove"
        @cancel="removing = ''"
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
          <template #node-icon="{ depth, expanded }">
            <template v-if="!depth">
              <ITablerFolderOpen v-if="expanded" />
              <ITablerFolder v-else />
            </template>
          </template>

          <template #node-content="{ node }">
            <PScrollText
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
              @remove-workspace="removing = $event"
            />
          </template>

          <template #empty>{{ t('chat.noSessions') }}</template>
        </PTree>
      </PConfirmPopover>
    </PScrollable>
  </div>
</template>
