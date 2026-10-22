<script lang="ts" setup>
import type {
  ChatContainer,
  ChatSessionStatus,
  ChatSessionSummary,
} from '../../../shared/chat/chat.js'
import { computed } from 'vue'
import { containerOf, sessionOf } from '../../composables/layout/use-sidebar-tree.js'
import { deleteChat, setChatArchived } from '../../composables/use-chat.js'

const props = defineProps<{
  node: { value: string | number }
  archivedView: boolean
}>()

const emit = defineEmits<{
  'remove-workspace': [id: string]
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const session = computed(() => sessionOf(props.node.value))
const container = computed(() => containerOf(props.node.value))

// `read` maps to no class, so the dot renders nothing while no reply is waiting for the user. The
// weights differ per hue because the palette does not ship every step.
const statusDot: Record<ChatSessionStatus, string> = {
  running: 'bg-blue-600',
  done: 'bg-green-600',
  error: 'bg-red-600',
  interrupted: 'bg-amber-600',
  read: '',
}

const removeSession = async (target: ChatSessionSummary) => {
  await deleteChat(target.id)

  if ((route.params as Record<string, unknown>).id === target.id) {
    void router.push('/')
  }
}

const newSession = (target: Pick<ChatContainer, 'id'>) => {
  void router.push({ path: '/', query: { container: target.id } })
}
</script>

<template>
  <span class="flex shrink-0 items-center gap-1">
    <template v-if="session">
      <span
        v-if="statusDot[session.status]"
        class="size-1.5 shrink-0 rounded-full"
        :class="statusDot[session.status]"
        :title="t(`chat.status.${session.status}`)"
      />

      <PTimeAgo
        :value="session.updatedAt"
        class="text-xs pe-0.5 text-foreground-secondary text-trim-both group-hover:hidden"
      />

      <div class="hidden group-hover:block group-focus-within:flex">
        <PButton
          v-if="session.archived"
          icon
          size="xxs"
          variant="ghost"
          class="text-red-900 hover:bg-gray-alpha-200"
          :aria-label="t('chat.deleteChat')"
          :title="t('chat.deleteChat')"
          @click.stop="removeSession(session)"
        >
          <ITablerTrash />
        </PButton>

        <PButton
          icon
          size="xxs"
          variant="ghost"
          class="hover:bg-gray-alpha-200"
          :aria-label="session.archived ? t('chat.unarchive') : t('chat.archive')"
          :title="session.archived ? t('chat.unarchive') : t('chat.archive')"
          @click.stop="setChatArchived(session.id, !session.archived)"
        >
          <ITablerArchiveOff v-if="session.archived" />
          <ITablerArchive v-else />
        </PButton>
      </div>
    </template>

    <template v-else-if="container && !archivedView">
      <PButton
        icon
        size="xxs"
        variant="ghost"
        class="hover:bg-gray-alpha-200 hidden group-hover:flex"
        :aria-label="t('chat.newSession')"
        :title="t('chat.newSession')"
        @click.stop="newSession(container)"
      >
        <ITablerPlusFilled />
      </PButton>

      <PButton
        v-if="container.kind !== 'default'"
        icon
        size="xxs"
        variant="ghost"
        data-remove-workspace
        class="hover:bg-gray-alpha-200 text-red-900 hidden group-hover:flex"
        :aria-label="t('chat.removeWorkspace')"
        :title="t('chat.removeWorkspace')"
        @click.stop="emit('remove-workspace', container.id)"
      >
        <ITablerTrash />
      </PButton>
    </template>
  </span>
</template>
