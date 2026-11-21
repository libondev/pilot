<script setup lang="ts">
import type { ChatFileChange } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import { chatContainers } from '../../composables/chat/state.js'
import { useChatSessionContext } from '../../contexts/chat-session.js'
import { usePanesContext } from '../../contexts/panes.js'
import ChatFold from './ChatFold.vue'

const props = defineProps<{ files: readonly ChatFileChange[]; seq: number }>()

const chat = useChatSessionContext()
const { panel } = usePanesContext()
const { t } = useI18n()

const expanded = ref(false)

const sessionId = computed(() => chat.chat.value?.session.id ?? '')

const roots = computed(
  () =>
    chatContainers.value.find((entry) => entry.id === chat.chat.value?.session.containerId)
      ?.roots ?? [],
)

const slashed = (path: string) => path.replaceAll('\\', '/')

const withoutTrailing = (path: string) => path.replace(/\/+$/, '')

// The answer names a file the way the workspace does; the root label only earns its place in a
// workspace that has more than one folder
const pathOf = (path: string) => {
  const value = slashed(path)
  const root = roots.value.find((entry) =>
    value.toLowerCase().startsWith(`${withoutTrailing(slashed(entry.path)).toLowerCase()}/`),
  )

  if (!root) {
    return value
  }

  const base = withoutTrailing(slashed(root.path))
  const relative = value.slice(base.length + 1)

  return roots.value.length > 1
    ? `${root.name?.trim() || base.split('/').pop() || ''}/${relative}`
    : relative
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

// A file too large to compare has no counts; the row says so by leaving them out
const measured = computed(() => props.files.some((file) => file.added !== undefined))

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

// A row opens the diff of the file in this turn, not the file: what the turn did is the question
const open = (file: ChatFileChange) => {
  // Git saw a file that was already dirty before the turn: nothing recorded where the turn started,
  // so the file itself is the only honest thing to open
  if (file.fromGit && !file.fromHead) {
    panel.open({ kind: 'file', path: file.path })

    return
  }

  panel.open({
    kind: 'turn-diff',
    sessionId: sessionId.value,
    seq: props.seq,
    path: file.path,
    ...(file.fromHead ? { base: 'head' as const } : {}),
  })
}

// The row's tooltip says what a click does: a diff where one exists, the file where it does not
const hintOf = (file: ChatFileChange) =>
  file.fromGit && !file.fromHead
    ? t('chat.changes.openFile', { path: file.path })
    : t('chat.changes.open', { path: file.path })
</script>

<template>
  <ChatFold
    :open="expanded"
    summary-class="w-full text-xs"
    content-class="pbs-1"
    @update:open="expanded = $event"
  >
    <template #icon>
      <ITablerFileDiff class="size-3.5 shrink-0" />
    </template>

    <span class="font-medium">{{ t('chat.changes.title', { count: files.length }) }}</span>

    <template #meta>
      <span v-if="measured" class="shrink-0 text-xs tabular-nums">
        <span class="text-green-700">+{{ total.added }}</span>
        <span class="ms-1 text-red-700">−{{ total.removed }}</span>
      </span>
    </template>

    <template #content>
      <div class="rounded-lg border bg-background-100 overflow-hidden">
        <button
          v-for="file in files"
          :key="file.path"
          type="button"
          class="w-full min-w-0 flex items-center gap-1 px-2 py-1.5 text-start text-xs hover:bg-background-hover"
          :title="hintOf(file)"
          @click="open(file)"
        >
          <span class="w-3 shrink-0 font-medium" :class="markClass[file.status]" aria-hidden="true">
            {{ mark[file.status] }}
          </span>
          <span class="sr-only">{{ t(`chat.changes.status.${file.status}`) }}</span>
          <span class="min-w-0 flex-1 truncate font-mono text-foreground">
            {{ pathOf(file.path) }}
          </span>

          <template v-if="file.added !== undefined">
            <span class="text-green-700 text-xs tabular-nums">+{{ file.added }}</span>
            <span class="ms-1 text-red-700 text-xs tabular-nums">−{{ file.removed ?? 0 }}</span>
          </template>
        </button>

        <div class="border-t px-2 py-1 text-[11px] text-foreground-secondary">
          {{ t('chat.changes.scope') }}
        </div>
      </div>
    </template>
  </ChatFold>
</template>
