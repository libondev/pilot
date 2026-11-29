<script lang="ts" setup>
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type { TreeOption } from 'pxd'
import { computed } from 'vue'
import { setChatArchived } from '../../composables/chat/conversations.js'
import { containerOf, sessionOf } from '../../composables/layout/use-sidebar-tree.js'

const props = defineProps<{
  node: TreeOption
  archivedView: boolean
  confirming: boolean
}>()

const emit = defineEmits<{
  'remove-workspace': [id: string]
  'remove-session': [id: string]
  rename: [value: string]
}>()

const router = useRouter()

const session = computed(() => sessionOf(props.node.value))
const container = computed(() => containerOf(props.node.value))

const newSession = (target: Pick<ChatContainer, 'id'>) => {
  void router.push({ path: '/', query: { container: target.id } })
}
</script>

<template>
  <template v-if="session">
    <PTimeAgo :value="session.updatedAt" class="text-xs text-foreground-secondary text-trim-both" />

    <div
      class="shrink-0 flex items-center gap-0.5 p-1 ps-2 absolute right-0 inset-y-0 rounded-r-inherit bg-background-200 before:pointer-events-none before:absolute before:inset-y-0 before:-start-3 before:w-3 before:content-[''] before:bg-linear-to-r before:from-transparent before:to-background-200 motion-safe:transition-opacity"
      :class="
        confirming
          ? 'opacity-100'
          : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
      "
    >
      <PButton
        icon-only
        size="xxs"
        variant="ghost"
        class="hover:bg-gray-alpha-200"
        :aria-label="$t('chat.renameChat')"
        :title="$t('chat.renameChat')"
        @click.stop="emit('rename', String(node.value))"
      >
        <ITablerPencil />
      </PButton>

      <PButton
        v-if="session.archived"
        icon-only
        size="xxs"
        variant="ghost"
        class="text-red-900 hover:bg-gray-alpha-200"
        data-remove-session
        :aria-label="$t('chat.deleteChat')"
        :title="$t('chat.deleteChat')"
        :data-agent-confirm="$t('chat.deleteChatDescription')"
        @click.stop="emit('remove-session', session.id)"
      >
        <ITablerTrash />
      </PButton>

      <PButton
        icon-only
        size="xxs"
        variant="ghost"
        class="hover:bg-gray-alpha-200"
        :aria-label="session.archived ? $t('chat.unarchive') : $t('chat.archive')"
        :title="session.archived ? $t('chat.unarchive') : $t('chat.archive')"
        @click.stop="setChatArchived(session.id, !session.archived)"
      >
        <ITablerArchiveOff v-if="session.archived" />
        <ITablerArchive v-else />
      </PButton>
    </div>
  </template>

  <template v-else-if="container && !archivedView">
    <div
      class="shrink-0 flex items-center gap-0.5 p-1 absolute right-0 inset-y-0 motion-safe:transition-opacity"
      :class="
        confirming
          ? 'opacity-100'
          : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
      "
    >
      <template v-if="container.kind !== 'default'">
        <PButton
          icon-only
          size="xxs"
          variant="ghost"
          data-remove-workspace
          class="text-red-900 hover:bg-gray-alpha-200"
          :aria-label="$t('chat.removeWorkspace')"
          :title="$t('chat.removeWorkspace')"
          :data-agent-confirm="$t('chat.removeWorkspaceHint')"
          @click.stop="emit('remove-workspace', container.id)"
        >
          <ITablerTrash />
        </PButton>

        <PButton
          icon-only
          size="xxs"
          variant="ghost"
          class="hover:bg-gray-alpha-200"
          :aria-label="$t('chat.renameWorkspace')"
          :title="$t('chat.renameWorkspace')"
          @click.stop="emit('rename', String(node.value))"
        >
          <ITablerPencil />
        </PButton>
      </template>

      <PButton
        icon-only
        size="xxs"
        variant="ghost"
        class="hover:bg-gray-alpha-200"
        :aria-label="$t('chat.newSession')"
        :title="$t('chat.newSession')"
        @click.stop="newSession(container)"
      >
        <ITablerPlusFilled />
      </PButton>
    </div>
  </template>
</template>
