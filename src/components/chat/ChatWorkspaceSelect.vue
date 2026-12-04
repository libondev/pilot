<script setup lang="ts">
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type { ListOptionEntry } from 'pxd'
import { computed, markRaw } from 'vue'
import ITablerFileCode from '~icons/tabler/file-code'
import ITablerFolder from '~icons/tabler/folder'
import ITablerMessageCircle from '~icons/tabler/message-circle'
import ITablerUsersGroup from '~icons/tabler/users-group'
import { chatContainers } from '../../composables/chat/state.js'
import { useContainerName } from '../../composables/layout/use-sidebar-tree.js'
import { defaultWorkspaceDir } from '../../composables/use-default-workspace.js'

const props = defineProps<{
  modelValue: string
  disabled?: boolean
}>()

const emit = defineEmits<{
  change: [value: string]
}>()

const { t } = useI18n()
const nameOf = useContainerName()

const icons = {
  default: markRaw(ITablerMessageCircle),
  folder: markRaw(ITablerFolder),
  group: markRaw(ITablerUsersGroup),
  workspace: markRaw(ITablerFileCode),
}

const current = computed(() => chatContainers.value.find((entry) => entry.id === props.modelValue))

const detailOf = (container: ChatContainer) => {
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
    icon: icons[container.kind],
    disabled: !container.available,
  })),
)

const change = (value: unknown) => {
  if (typeof value === 'string') {
    emit('change', value)
  }
}
</script>

<template>
  <PSelect
    filterable
    variant="ghost"
    size="xs"
    :suffix-icon="false"
    :match-width="false"
    :max-width="360"
    position="bottom-start"
    class="chat-workspace-class w-max max-w-full"
    trigger-class="text-sm font-medium"
    :search-placeholder="t('chat.mention.search')"
    :model-value="modelValue"
    :options="options"
    :disabled="disabled"
    :title="disabled ? t('chat.workspaceSwitch.locked') : t('chat.workspaceSwitch.change')"
    @update:model-value="change"
  />
</template>
