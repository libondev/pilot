<script setup lang="ts">
import type { ListOptionEntry } from 'pxd'
import { computed, markRaw, shallowRef } from 'vue'
import ITablerCopy from '~icons/tabler/copy'
import ITablerDots from '~icons/tabler/dots'
import ITablerDownload from '~icons/tabler/download'
import ITablerFileDiff from '~icons/tabler/file-diff'
import ITablerReload from '~icons/tabler/reload'
import ITablerUpload from '~icons/tabler/upload'
import ITablerWand from '~icons/tabler/wand'
import { defaultChatContainerId } from '../../../shared/chat/chat.js'
import { regenerateChatTitle, renameChatSession } from '../../composables/chat/conversations.js'
import { useCurrentChatSession } from '../../composables/chat/session.js'
import {
  chatContainers,
  containerOf,
  requestError,
  sessionById,
} from '../../composables/chat/state.js'
import { useChatTransfer } from '../../composables/chat/use-chat-transfer.js'
import { useInlineRename } from '../../composables/layout/use-inline-rename.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { usePanesContext } from '../../contexts/panes.js'
import ChatRefreshContextDialog from '../chat/ChatRefreshContextDialog.vue'

const { t } = useI18n()
const route = useRoute('/sessions/[id]')
const { panel } = usePanesContext()
const current = useCurrentChatSession()
const containerNameOf = useContainerName()

const sessionId = computed(() => route.params.id)

// The URL names the conversation, so the bar follows it at once; the open state lags a read behind, and
// only a draft has nothing stored to read.
const open = computed(() => current.value?.chat.value?.session)
const stored = computed(() => sessionById.value.get(sessionId.value))
const streaming = computed(() => current.value?.streaming.value ?? false)

const title = computed(() => {
  if (!sessionId.value) {
    return t('app.name')
  }

  const sessionTitle =
    stored.value?.title ||
    (open.value?.id === sessionId.value ? open.value.title : '') ||
    t('chat.newChat')

  return sessionTitle
})

const currentContainerId = computed(() => {
  const containerId = stored.value?.containerId || open.value?.containerId

  if (!containerId) {
    return ''
  }

  const known =
    !chatContainers.value.length || chatContainers.value.some((entry) => entry.id === containerId)

  // A removed workspace resolves to the default one
  return known ? containerId : defaultChatContainerId
})

const workspaceName = computed(() => {
  const container = sessionId.value ? containerOf(currentContainerId.value) : undefined

  return container ? containerNameOf(container) : ''
})

const openChanges = () => {
  if (currentContainerId.value) {
    panel.open({ kind: 'changes', containerId: currentContainerId.value })
  }
}

const { exporting, importing, copySessionId, exportChat, importChat } = useChatTransfer({
  sessionId: () => open.value?.id ?? sessionId.value,
})

const retitling = shallowRef(false)

const { renaming, renameText, renameInput, beginRename, commitRename } = useInlineRename({
  nameOf: (id) => sessionById.value.get(id)?.title ?? '',
  commit: (id, next) => void renameChatSession(id, next),
})

const canRename = computed(() => Boolean(sessionId.value && stored.value))

const startRename = () => {
  if (canRename.value) {
    beginRename(sessionId.value)
  }
}

const regenerateTitle = async () => {
  const id = open.value?.id ?? sessionId.value

  if (!id || retitling.value) {
    return
  }

  requestError.value = ''
  retitling.value = true

  try {
    await regenerateChatTitle(id)
  } finally {
    retitling.value = false
  }
}

/** One header menu for the occasional actions, so a new one costs an entry, not an icon. */
const headerActions = computed<ListOptionEntry[]>(() => {
  const entries: ListOptionEntry[] = []

  if (!stored.value?.archived) {
    entries.push({
      label: t('chat.viewChanges'),
      value: 'changes',
      icon: markRaw(ITablerFileDiff),
    })
  }

  if (stored.value && !stored.value.archived) {
    entries.push({
      label: t('chat.refreshContext.title'),
      value: 'refresh',
      icon: markRaw(ITablerReload),
      disabled: streaming.value,
    })

    entries.push({
      label: retitling.value ? t('chat.regeneratingTitle') : t('chat.regenerateTitle'),
      value: 'regenerate-title',
      icon: markRaw(ITablerWand),
      disabled: retitling.value,
    })
  }

  if (stored.value) {
    entries.push({
      label: t('chat.copySessionId'),
      value: 'copy-id',
      icon: markRaw(ITablerCopy),
    })

    entries.push({
      label: t('chat.exportChat'),
      value: 'export',
      icon: markRaw(ITablerDownload),
      disabled: exporting.value,
    })
  }

  entries.push({
    label: t('chat.importChat'),
    value: 'import',
    icon: markRaw(ITablerUpload),
    disabled: importing.value,
  })

  return entries
})

const refreshConfirm = shallowRef(false)

const runHeaderAction = (value: unknown) => {
  if (value === 'changes') {
    openChanges()
  } else if (value === 'regenerate-title') {
    void regenerateTitle()
  } else if (value === 'refresh') {
    refreshConfirm.value = true
  } else if (value === 'copy-id') {
    void copySessionId()
  } else if (value === 'export') {
    void exportChat()
  } else if (value === 'import') {
    void importChat()
  }
}
</script>

<template>
  <div class="min-w-0 flex flex-1 items-center bg-inherit">
    <div
      class="min-w-0 flex flex-1 items-center text-sm font-medium whitespace-nowrap truncate text-foreground"
    >
      <template v-if="workspaceName">
        <span class="min-w-0 max-sm:hidden">{{ workspaceName }}</span>
        <span class="min-w-0 max-sm:hidden text-foreground-secondary ms-1.5 me-0.5">/</span>
      </template>

      <input
        v-if="renaming === sessionId"
        ref="renameInput"
        v-model="renameText"
        spellcheck="false"
        class="header-session-title min-w-0 w-max appearance-none px-1 bg-transparent truncate outline-none"
        @click.stop
        @keydown.stop
        @blur.stop="renaming = ''"
        @change="commitRename"
        @keydown.escape="renaming = ''"
        @keydown.enter="commitRename"
      />
      <h1
        v-else
        class="min-w-0 truncate px-1 py-1 rounded-sm hover:bg-gray-alpha-100"
        :class="{ 'header-session-title': canRename }"
        @dblclick="startRename"
      >
        {{ title }}
      </h1>
    </div>

    <div v-if="sessionId" class="bg-inherit flex gap-1 flex-nowrap items-center">
      <PDropdown position="bottom-end" :options="headerActions" @change="runHeaderAction">
        <PButton
          icon-only
          size="xs"
          variant="ghost"
          data-press-ok
          :title="t('chat.moreActions')"
          :aria-label="t('chat.moreActions')"
        >
          <ITablerDots class="text-sm" />
        </PButton>
      </PDropdown>

      <ChatRefreshContextDialog
        v-if="current"
        :session="current"
        :open="refreshConfirm"
        @close="refreshConfirm = false"
      />
    </div>
  </div>
</template>
