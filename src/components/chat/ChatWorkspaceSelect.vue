<script setup lang="ts">
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type { ListOptionEntry } from 'pxd'
import { computed, markRaw } from 'vue'
import ITablerFileCode from '~icons/tabler/file-code'
import ITablerFolder from '~icons/tabler/folder'
import ITablerMessageCircle from '~icons/tabler/message-circle'
import ITablerStack2 from '~icons/tabler/stack-2'
import ITablerTerminal2 from '~icons/tabler/terminal-2'
import ITablerUsersGroup from '~icons/tabler/users-group'
import { defaultChatContainerId } from '../../../shared/chat/chat.js'
import { chatContainers } from '../../composables/chat/state.js'
import { useDraftWorkspaceSwitch } from '../../composables/chat/use-draft-workspace-switch.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import {
  isRemoteContainer,
  useConnectionDisplay,
} from '../../composables/use-connection-display.js'
import { defaultWorkspaceDir } from '../../composables/use-default-workspace.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'

const { t } = useI18n()
const nameOf = useContainerName()
const chat = useChatSessionContext()
const { remoteWorkspaceDetail } = useConnectionDisplay()
const { switchTo } = useDraftWorkspaceSwitch(() => chat)

const icons = {
  default: markRaw(ITablerMessageCircle),
  folder: markRaw(ITablerFolder),
  group: markRaw(ITablerUsersGroup),
  workspace: markRaw(ITablerFileCode),
}

const currentContainerId = computed(() => {
  const containerId = chat.chat.value?.session.containerId

  if (!containerId) {
    return ''
  }

  const known =
    !chatContainers.value.length || chatContainers.value.some((entry) => entry.id === containerId)

  // A removed workspace resolves to the default one; never name an id the selector cannot show
  return known ? containerId : defaultChatContainerId
})

const currentContainer = computed(() =>
  chatContainers.value.find((container) => container.id === currentContainerId.value),
)

const prefixIcon = computed(() => {
  const container = currentContainer.value

  return container && isRemoteContainer(container)
    ? markRaw(ITablerTerminal2)
    : markRaw(ITablerFolder)
})

const disabled = computed(() => !chat.draft.value || chat.streaming.value || chat.switching.value)

const iconOf = (container: ChatContainer) => {
  if (isRemoteContainer(container)) {
    return markRaw(ITablerTerminal2)
  }

  if (container.kind === 'workspace' && container.file === null) {
    return markRaw(ITablerStack2)
  }

  return icons[container.kind]
}

const isDisabled = (container: ChatContainer) =>
  !container.available && !isRemoteContainer(container)

const detailOf = (container: ChatContainer) => {
  const remote = remoteWorkspaceDetail(container)

  if (remote !== undefined) {
    return remote
  }

  if (!container.available) {
    return t('chat.workspaceMissing')
  }

  if (container.kind === 'default') {
    return defaultWorkspaceDir.value || t('chat.defaultWorkspaceHint')
  }

  if (container.kind === 'group') {
    return t('chat.groupDetail')
  }

  return container.file ?? container.roots.map((root) => root.name ?? root.path).join(', ')
}

const options = computed<ListOptionEntry[]>(() =>
  chatContainers.value.map((container) => ({
    value: container.id,
    label: nameOf(container),
    description: detailOf(container),
    icon: iconOf(container),
    disabled: isDisabled(container),
  })),
)

const change = (value: unknown) => {
  if (typeof value === 'string') {
    void switchTo(value)
  }
}
</script>

<template>
  <PSelect
    filterable
    variant="ghost"
    position="top-start"
    :suffix-icon="false"
    :match-width="false"
    :max-width="360"
    class="chat-workspace-select w-max max-w-56 min-w-0"
    trigger-class="text-[0.8125rem]"
    :search-placeholder="t('chat.mention.search')"
    :model-value="currentContainerId"
    :options="options"
    :disabled="disabled"
    :title="t('chat.workspaceSwitch.change')"
    @update:model-value="change"
  >
    <template #prefix>
      <component :is="prefixIcon" />
    </template>
  </PSelect>
</template>
