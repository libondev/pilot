<script lang="ts" setup>
import type { ChatContainer } from '../../../shared/chat/chat.js'
import type { TreeNode } from 'pxd'
import { computed } from 'vue'
import { setChatArchived } from '../../composables/chat/conversations.js'
import { containerOfNode, sessionOf } from '../../composables/layout/use-sidebar-tree.js'

const props = defineProps<{
  node: TreeNode
  archivedView: boolean
}>()

const emit = defineEmits<{
  rename: [value: string]
}>()

const router = useRouter()

const session = computed(() => sessionOf(props.node.value))
const container = computed(() => containerOfNode(props.node.value))

const newSession = (target: Pick<ChatContainer, 'id'>) => {
  void router.push({ path: '/', query: { container: target.id } })
}
</script>

<template>
  <template v-if="session">
    <PTimeAgo
      :value="session.updatedAt"
      class="text-xs text-foreground-secondary min-w-12 text-end text-trim-both group-hover:opacity-0 group-focus-within:opacity-0"
    />

    <div
      class="shrink-0 flex items-center gap-0.5 p-1 absolute end-0 inset-y-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
    >
      <PButton
        icon-only
        data-press-ok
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
      class="shrink-0 flex items-center gap-0.5 p-1 absolute end-0 inset-y-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
    >
      <template v-if="container.kind !== 'default'">
        <PButton
          icon-only
          data-press-ok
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
        data-press-ok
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
