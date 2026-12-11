<script lang="ts" setup>
import type { ListOptionEntry, ListOptionSelected } from 'pxd'
import { useHotkey } from '@tanstack/vue-hotkeys'
import PCommand from 'pxd/components/command'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import ITablerSearch from '~icons/tabler/search'
import { sessions } from '../../composables/chat/state.js'
import { useSessionStatus } from '../../composables/layout/use-session-status.js'
import {
  containerOf,
  containerValue,
  expandContainers,
  sessionOf,
  sessionValue,
  useContainerName,
} from '../../composables/layout/use-sidebar-tree.js'
import { modKey } from '../../i18n/shortcut.js'

const { t } = useI18n()
const router = useRouter()
const containerName = useContainerName()
const { markOf: statusMarkOf, labelOf: statusLabelOf } = useSessionStatus()

const open = ref(false)

const containerLabel = (containerId: string) => {
  const container = containerOf(containerValue(containerId))

  return container ? containerName(container) : ''
}

const options = computed<ListOptionEntry[]>(() => {
  if (!open.value) {
    return []
  }

  return [...sessions.value]
    .sort((a, b) => (b.updatedAt < a.updatedAt ? -1 : b.updatedAt > a.updatedAt ? 1 : 0))
    .map((session) => ({
      label: session.title || t('chat.untitled'),
      value: sessionValue(session.id),
      description: [
        containerLabel(session.containerId),
        session.archived ? t('chat.archived') : '',
        statusLabelOf(session),
      ]
        .filter(Boolean)
        .join(' · '),
    }))
})

const onSelect = (item: ListOptionSelected) => {
  const session = sessionOf(item.value)

  if (!session) {
    return
  }

  expandContainers([containerValue(session.containerId)])
  void router.push(`/sessions/${session.id}`)
}

useHotkey('Mod+K', () => {
  open.value = true
})
</script>

<template>
  <PButton
    icon-only
    data-press-ok
    variant="ghost"
    :title="t('chat.searchChatsShortcut', { mod: modKey })"
    :aria-label="t('chat.searchChats')"
    @click="open = true"
  >
    <ITablerSearch />
  </PButton>

  <PCommand
    v-model="open"
    virtual
    :options="options"
    :placeholder="t('chat.searchChats')"
    @select="onSelect"
  >
    <template #item="{ item }">
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <div class="min-w-0 flex-1">
          <div class="min-w-0 truncate">{{ item.label }}</div>

          <div
            v-if="item.description"
            :title="item.description"
            class="min-w-0 truncate mbs-0.5 text-xs text-foreground-secondary"
          >
            {{ item.description }}
          </div>
        </div>

        <component
          v-if="statusMarkOf(sessionOf(item.value))"
          :is="statusMarkOf(sessionOf(item.value))?.icon"
          :class="statusMarkOf(sessionOf(item.value))?.class"
          :title="statusLabelOf(sessionOf(item.value))"
          class="size-em shrink-0"
        />
      </div>
    </template>
  </PCommand>
</template>
