<script setup lang="ts">
import type { ChatFileChange } from '../../../shared/chat/chat.js'
import { isNil } from 'pxd/utils/is'
import { computed, ref } from 'vue'
import { workspaceRootLabel } from '../../../shared/chat/workspace-labels.js'
import { stripTrailingSeparators, toPosixPath } from '../../../shared/core/path-text.js'
import { containerRootsOf } from '../../composables/chat/state.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'
import ChatFold from './ChatFold.vue'

const props = defineProps<{ files: readonly ChatFileChange[]; seq: number }>()

const chat = useChatSessionContext()
const { panel } = usePanesContext()
const { t } = useI18n()

const expanded = ref(false)

const sessionId = computed(() => chat.chat.value?.session.id ?? '')

const roots = computed(() => containerRootsOf(chat.chat.value?.session.containerId))

// The root label only earns its place in a workspace that has more than one folder
const pathOf = (path: string) => {
  const value = toPosixPath(path)
  const root = roots.value.find((entry) =>
    value
      .toLowerCase()
      .startsWith(`${stripTrailingSeparators(toPosixPath(entry.path)).toLowerCase()}/`),
  )

  if (!root) {
    return value
  }

  const base = stripTrailingSeparators(toPosixPath(root.path))
  const relative = value.slice(base.length + 1)

  return roots.value.length > 1 ? `${workspaceRootLabel(root)}/${relative}` : relative
}

const total = computed(() =>
  props.files.reduce(
    (sum, file) => ({
      added: sum.added + (file.added ?? 0),
      removed: sum.removed + (file.removed ?? 0),
    }),
    { added: 0, removed: 0 },
  ),
)

// A file too large to compare carries no counts
const measured = computed(() => props.files.some((file) => !isNil(file.added)))

const mark: Record<ChatFileChange['status'], string> = {
  created: 'A',
  modified: 'M',
  deleted: 'D',
}

const markClass: Record<ChatFileChange['status'], string> = {
  created: 'text-green-700',
  modified: 'text-amber-700',
  deleted: 'text-red-700',
}

// A row carrying `fromGit` was stored without a checkpoint: the file itself is all there is to open
const open = (file: ChatFileChange) => {
  if ((file as ChatFileChange & { fromGit?: boolean }).fromGit === true) {
    panel.open({ kind: 'file', path: file.path })

    return
  }

  panel.open({
    kind: 'turn-diff',
    sessionId: sessionId.value,
    seq: props.seq,
    path: file.path,
  })
}
</script>

<template>
  <ChatFold
    :open="expanded"
    summary-class="w-full text-xs"
    content-class="pbs-1"
    @update:open="expanded = $event"
  >
    <template #icon>
      <ITablerFileDiff class="size-3.5 shrink-0 -mbs-0.5 ms-0.5" />
    </template>

    <span class="font-medium -ms-1 me-1">{{
      t('chat.changes.title', { count: files.length })
    }}</span>

    <template #meta>
      <span v-if="measured" class="shrink-0 text-xs">
        <span class="text-green-900">+{{ total.added }}</span>
        <span class="ms-1 text-red-900">−{{ total.removed }}</span>
      </span>
    </template>

    <template #content>
      <div class="rounded-lg border bg-background-100 overflow-hidden p-1">
        <button
          v-for="file in files"
          :key="file.path"
          type="button"
          class="w-full min-w-0 flex rounded-md items-center gap-1 px-2 py-1.5 text-start text-xs hover:bg-background-hover"
          :title="t('chat.changes.open', { path: file.path })"
          @click="open(file)"
        >
          <span class="w-3 shrink-0 font-medium" :class="markClass[file.status]" aria-hidden="true">
            {{ mark[file.status] }}
          </span>
          <span class="sr-only">{{ t(`chat.changes.status.${file.status}`) }}</span>
          <span class="min-w-0 flex-1 truncate font-mono text-foreground">
            {{ pathOf(file.path) }}
          </span>

          <template v-if="!isNil(file.added)">
            <span class="text-green-900 text-xs">+{{ file.added }}</span>
            <span class="ms-1 text-red-900 text-xs">−{{ file.removed ?? 0 }}</span>
          </template>
        </button>

        <div class="border-t mbs-1 -mx-1 px-2 py-1 text-[11px] text-foreground-secondary">
          {{ t('chat.changes.scope') }}
        </div>
      </div>
    </template>
  </ChatFold>
</template>
