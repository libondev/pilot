<script setup lang="ts">
import type {
  InstructionFileEntry,
  InstructionFileInfo,
} from '../../../shared/settings/instructions.js'
import { computed, onMounted, ref, watch } from 'vue'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

/**
 * The user's own instruction files. A workspace root's AGENTS.md is deliberately not listed here: it
 * belongs to the workspace a conversation is filed under, while this page is one page for the whole
 * app, and it applies without being added.
 */

const { t, n } = useI18n()

const entries = computed(() => appSettings.value.instructionFiles)
const info = ref<Record<string, InstructionFileInfo>>({})
const error = ref('')

const paths = computed(() => entries.value.map((entry) => entry.path))

const refresh = async () => {
  if (!api) {
    return
  }

  try {
    const rows = await api.instructions.inspect(paths.value)
    info.value = Object.fromEntries(rows.map((row) => [row.path, row]))
  } catch (cause) {
    error.value = errorText(cause)
  }
}

onMounted(refresh)
// Adding or removing a row changes what has to be measured; a switch does not
watch(() => paths.value.join('\n'), refresh)

/** Copied field by field: an array held in reactive state carries proxies the IPC clone rejects. */
const plain = (list: readonly InstructionFileEntry[]) =>
  list.map((entry) => ({ path: entry.path, enabled: entry.enabled }))

const add = async () => {
  if (!api) {
    return
  }

  try {
    const picked = await api.instructions.pick()
    const known = new Set(paths.value)
    const added = picked.filter((path) => !known.has(path))

    if (added.length) {
      await setSetting('instructionFiles', [
        ...plain(entries.value),
        ...added.map((path) => ({ path, enabled: true })),
      ])
    }
  } catch (cause) {
    error.value = errorText(cause)
  }
}

const remove = (path: string) =>
  void setSetting('instructionFiles', plain(entries.value.filter((entry) => entry.path !== path)))

const toggle = (path: string, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  void setSetting(
    'instructionFiles',
    plain(
      entries.value.map((entry) => (entry.path === path ? { ...entry, enabled: value } : entry)),
    ),
  )
}

const nameOf = (entry: InstructionFileEntry) =>
  info.value[entry.path]?.name ?? entry.path.split(/[\\/]/).pop() ?? entry.path

const metaOf = (entry: InstructionFileEntry) => {
  const row = info.value[entry.path]

  if (!row) {
    return '0 B · ≈ 0 tokens'
  }

  const size = row.bytes < 1024 ? `${row.bytes} B` : `${(row.bytes / 1024).toFixed(1)} KB`
  const tokens = t('settings.instructions.tokens', { count: n(row.tokens, 'tokens') }, row.tokens)

  return [size, tokens].filter(Boolean).join(' · ')
}

const reveal = (path: string) => void api?.instructions.reveal(path)
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.instructions.title')"
    :description="t('settings.sections.instructions.description')"
  >
    <template #actions>
      <PButton size="sm" @click="add">
        <ITablerPlus />
        {{ t('settings.instructions.add') }}
      </PButton>
    </template>

    <p class="text-xs text-foreground-secondary">
      {{ t('settings.instructions.workspaceHint') }}
    </p>

    <PNote v-if="error" variant="error" :text="error" />

    <PNote v-if="!entries.length" :text="t('settings.instructions.empty')" />

    <div v-else class="divide-y rounded-lg border bg-background-100">
      <SettingRow
        v-for="entry in entries"
        :key="entry.path"
        :label="nameOf(entry)"
        :description="metaOf(entry)"
      >
        <template #default="{ labelId }">
          <div class="flex items-center gap-1">
            <PToggle
              :model-value="entry.enabled"
              :aria-labelledby="labelId"
              @change="toggle(entry.path, $event)"
            />

            <PButton
              icon
              size="xs"
              variant="ghost"
              :title="t('settings.instructions.reveal')"
              :aria-label="t('settings.instructions.reveal')"
              @click="reveal(entry.path)"
            >
              <ITablerFolderOpen />
            </PButton>

            <PButton
              icon
              size="xs"
              variant="ghost"
              class="text-red-900"
              :title="t('settings.instructions.remove')"
              :aria-label="t('settings.instructions.remove')"
              @click="remove(entry.path)"
            >
              <ITablerTrash />
            </PButton>
          </div>
        </template>

        <template #note>
          <p class="text-xs break-all text-foreground-secondary">{{ entry.path }}</p>

          <p v-if="info[entry.path]?.available === false" class="text-xs text-red-900">
            {{ t('settings.instructions.missing') }}
          </p>
        </template>
      </SettingRow>
    </div>
  </SettingsSection>
</template>
