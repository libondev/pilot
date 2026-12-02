<script lang="ts" setup>
import type { ChatContainer } from '../../shared/chat/chat.js'
import { useRouter } from 'vue-router'
import { openChatContainer } from '../composables/chat/conversations.js'
import { chatContainers } from '../composables/chat/state.js'
import { useContainerName } from '../composables/layout/use-sidebar-tree.js'
import { defaultWorkspaceDir } from '../composables/use-default-workspace.js'

const router = useRouter()
const { t } = useI18n()

const nameOf = useContainerName()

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

const open = (container: Pick<ChatContainer, 'id'>) => {
  void router.push({ path: '/', query: { container: container.id } })
}

const add = async (kind: 'folder' | 'workspace') => {
  const container = await openChatContainer(kind)

  if (container) {
    open(container)
  }
}
</script>

<template>
  <section class="h-full min-h-0 overflow-y-auto">
    <div class="mx-auto max-w-2xl px-6 py-16">
      <div class="mbe-4 flex flex-wrap items-center justify-between gap-2">
        <h1 class="text-lg font-medium text-foreground">{{ t('chat.pickWorkspace') }}</h1>

        <div class="flex items-center gap-2">
          <PButton variant="ghost" @click="add('workspace')">
            <template #prefix>
              <ITablerFileCode />
            </template>
            {{ t('chat.importWorkspaceFile') }}
          </PButton>

          <PButton variant="primary" @click="add('folder')">
            <template #prefix>
              <ITablerFolderPlus />
            </template>
            {{ t('chat.createWorkspace') }}
          </PButton>
        </div>
      </div>

      <div class="flex flex-col gap-1.5">
        <button
          v-for="container in chatContainers"
          :key="container.id"
          type="button"
          class="w-full flex items-center gap-2 text-foreground-secondary rounded-md border bg-background-100 px-3 py-2.5 text-start hover:bg-background-200 disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="!container.available"
          :title="detailOf(container)"
          @click="open(container)"
        >
          <ITablerMessageCircle v-if="container.kind === 'default'" class="shrink-0" />
          <ITablerFileCode v-else-if="container.kind === 'workspace'" class="shrink-0" />
          <ITablerFolder v-else-if="container.kind === 'folder'" class="shrink-0" />
          <ITablerUsersGroup v-else class="shrink-0" />

          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm text-foreground">{{ nameOf(container) }}</span>
            <span class="block truncate text-xs text-foreground-secondary">
              {{ detailOf(container) }}
            </span>
          </span>
        </button>
      </div>
    </div>
  </section>
</template>
