<script setup lang="ts">
import type { ChatModeInfo } from '../../../shared/chat/chat.js'
import { computed, ref } from 'vue'
import ITablerRefresh from '~icons/tabler/refresh'
import { useChatModes } from '../../composables/chat/use-chat-modes.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

/**
 * Every mode a conversation can run in: the built-ins, which live in the app, then the files found
 * in `~/.agents/modes`. A built-in lives inside the package, so it carries no reveal button; a user
 * mode file is opened where it lives, which is also how it is edited.
 */

const { t } = useI18n()

const { modes, error, refresh } = useChatModes()
const query = ref('')

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()

  if (!q) {
    return modes.value
  }

  return modes.value.filter((mode) =>
    `${mode.id} ${mode.label} ${mode.description ?? ''} ${mode.file ?? ''}`
      .toLowerCase()
      .includes(q),
  )
})

const reveal = (file: string) => {
  void api?.chat.revealMode(file)
}

const openFolder = () => {
  void api?.chat.openModesFolder()
}

/** A mode without a `tools` list allows everything; one that names tools says which. */
const toolsOf = (mode: ChatModeInfo) =>
  t('settings.chatModes.tools', {
    tools: mode.tools?.length ? mode.tools.join(', ') : t('settings.chatModes.allTools'),
  })
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.chatModes.title')"
    :description="t('settings.sections.chatModes.description')"
  >
    <template #actions>
      <PButton
        icon
        :title="t('settings.refresh')"
        :aria-label="t('settings.refresh')"
        @click="refresh"
      >
        <ITablerRefresh />
      </PButton>

      <PButton variant="primary" @click="openFolder">
        {{ t('settings.chatModes.openFolder') }}
      </PButton>
    </template>

    <p class="text-xs text-foreground-secondary">
      {{ t('settings.chatModes.hint') }}
    </p>

    <PNote v-if="error" variant="error" :text="error" />

    <div v-if="modes.length" class="flex flex-col gap-2">
      <PSearchInput
        v-model="query"
        :placeholder="t('settings.chatModes.search')"
        :aria-label="t('settings.chatModes.search')"
      />

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="mode in filtered"
          :key="mode.id"
          :label="mode.label"
          :description="mode.description"
        >
          <template #badge>
            <PBadge v-if="mode.builtin" variant="gray-subtle">
              {{ t('settings.chatModes.builtin') }}
            </PBadge>
          </template>

          <template #default>
            <PButton
              v-if="mode.file && !mode.builtin"
              icon
              size="xs"
              variant="ghost"
              :title="t('settings.chatModes.reveal')"
              :aria-label="t('settings.chatModes.reveal')"
              @click="reveal(mode.file)"
            >
              <ITablerFolderOpen />
            </PButton>
          </template>

          <template #note>
            <p
              v-if="mode.file && !mode.builtin"
              class="text-xs break-all text-foreground-secondary"
            >
              {{ mode.file }}
            </p>
            <p class="text-xs text-foreground-secondary">{{ toolsOf(mode) }}</p>
          </template>
        </SettingRow>

        <PNote v-if="!filtered.length" :text="t('settings.chatModes.noMatch')" />
      </div>
    </div>
  </SettingsSection>
</template>
