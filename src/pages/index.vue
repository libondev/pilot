<script lang="ts" setup>
import type { ChatContainer } from '../../shared/chat/chat.js'
import { useRoute, useRouter } from 'vue-router'
import ChatView from '../components/chat/ChatView.vue'
import { openChatContainer } from '../composables/chat/conversations.js'
import { chatContainers } from '../composables/chat/state.js'
import { useContainerName } from '../composables/layout/use-sidebar-tree.js'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()

// The workspace travels in the query instead of its own route: `/` is either the picker or the new
// conversation, and which one it is has to be visible in the URL so a reload stays where it was.
const containerId = computed(() =>
  typeof route.query.container === 'string' ? route.query.container : '',
)

const nameOf = useContainerName()

const detailOf = (container: ChatContainer) => {
  if (!container.available) {
    return t('chat.workspaceMissing')
  }

  if (container.kind === 'default') {
    return t('chat.defaultWorkspaceHint')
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
  <ChatView v-if="containerId" :container-id="containerId" />

  <section v-else class="h-full min-h-0 overflow-y-auto">
    <div class="mx-auto max-w-2xl px-6 py-16">
      <h1 class="text-lg font-medium text-foreground">{{ t('chat.pickWorkspace') }}</h1>
      <p class="mt-1 text-sm text-foreground-secondary">{{ t('chat.pickWorkspaceHint') }}</p>

      <div class="my-3 flex items-center gap-2 -ml-2.5">
        <PButton variant="ghost" @click="add('folder')">
          <template #prefix>
            <ITablerFolderPlus />
          </template>
          {{ t('chat.createWorkspace') }}
        </PButton>

        <PButton variant="ghost" @click="add('workspace')">
          <template #prefix>
            <ITablerFileCode />
          </template>
          {{ t('chat.importWorkspaceFile') }}
        </PButton>
      </div>

      <div class="flex flex-col gap-1.5">
        <button
          v-for="container in chatContainers"
          :key="container.id"
          type="button"
          class="w-full flex items-center gap-3 text-foreground-secondary rounded-md border bg-background-100 px-3 py-2.5 text-start hover:bg-background-200 disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="!container.available"
          :title="detailOf(container)"
          @click="open(container)"
        >
          <ITablerMessageCircle v-if="container.kind === 'default'" class="shrink-0" />
          <ITablerFileCode v-else-if="container.kind === 'workspace'" class="shrink-0" />
          <ITablerFolder v-else-if="container.kind === 'folder'" class="shrink-0" />
          <ITablerRobot v-else class="shrink-0" />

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
