<script setup lang="ts">
import type {
  CommandSourceEntry,
  CommandSourceInfo,
  CommandTemplate,
} from '../../../shared/commands/commands.js'
import { computed, onMounted, ref, watch } from 'vue'
import { builtinCommands, isBuiltinEnabled } from '../../composables/chat/builtin-commands.js'
import { containers, lastChat } from '../../composables/chat/state.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { errorText } from '../../i18n/errors.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

/**
 * Two layers, like the skill list: the sources the user imported with their switches, and below them
 * every command the composer offers — imported and discovered alike — one row each with its path.
 */

const { t } = useI18n()

const entries = computed(() => appSettings.value.commandSources)
const info = ref<Record<string, CommandSourceInfo>>({})
const rows = ref<CommandTemplate[]>([])
const query = ref('')
const error = ref('')

const paths = computed(() => entries.value.map((entry) => entry.path))

/** The workspace the list reflects: the open conversation's, else the first with roots. */
const rootPaths = computed(() => {
  const id = lastChat.value?.containerId
  const container =
    containers.value.find((entry) => entry.id === id) ??
    containers.value.find((entry) => entry.kind !== 'default' && entry.roots.length > 0)

  // Spread: container roots come out of reactive state, and the IPC clone rejects proxies
  return container ? [...container.roots].map((root) => root.path) : []
})

const filteredRows = computed(() => {
  const q = query.value.trim().toLowerCase()

  if (!q) {
    return rows.value
  }

  return rows.value.filter((row) =>
    `${row.name} ${row.description} ${row.path}`.toLowerCase().includes(q),
  )
})

const refresh = async () => {
  if (!api) {
    return
  }

  try {
    const [sourceRows, templateRows] = await Promise.all([
      api.commands.inspect(paths.value),
      api.commands.list(rootPaths.value),
    ])

    info.value = Object.fromEntries(sourceRows.map((row) => [row.path, row]))
    rows.value = templateRows
    error.value = ''
  } catch (cause) {
    error.value = errorText(cause)
  }
}

onMounted(refresh)
// Adding or removing a source changes what has to be loaded; a switch does too, since it changes
// which sources are enabled
watch(() => paths.value.join('\n'), refresh)
watch(() => entries.value.map((entry) => `${entry.path}:${entry.enabled}`).join('\n'), refresh)
watch(rootPaths, refresh)

/** Copied field by field: an array held in reactive state carries proxies the IPC clone rejects. */
const plain = (list: readonly CommandSourceEntry[]) =>
  list.map((entry) => ({ path: entry.path, enabled: entry.enabled }))

const add = async () => {
  if (!api) {
    return
  }

  try {
    const picked = await api.commands.pick()
    const known = new Set(paths.value)
    const added = picked.filter((path) => !known.has(path))

    if (added.length) {
      await setSetting('commandSources', [
        ...plain(entries.value),
        ...added.map((path) => ({ path, enabled: true })),
      ])
    }
  } catch (cause) {
    error.value = errorText(cause)
  }
}

const remove = (path: string) =>
  void setSetting('commandSources', plain(entries.value.filter((entry) => entry.path !== path)))

const toggle = (path: string, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  void setSetting(
    'commandSources',
    plain(
      entries.value.map((entry) => (entry.path === path ? { ...entry, enabled: value } : entry)),
    ),
  )
}

/** Only the switched-off ones are written, so a built-in added later is available by default. */
const toggleBuiltin = (name: string, value: unknown) => {
  if (typeof value !== 'boolean') {
    return
  }

  const next = { ...appSettings.value.commandToggles }

  if (value) {
    delete next[name]
  } else {
    next[name] = false
  }

  void setSetting('commandToggles', next)
}

const nameOf = (entry: CommandSourceEntry) => entry.path.split(/[\\/]/).pop() ?? entry.path

const sourceMetaOf = (path: string) => {
  const row = info.value[path]

  if (row?.error) {
    return row.error
  }

  const count = row?.names.length ?? 0

  return count > 0 ? t('settings.commands.sourceNames', count) : t('settings.commands.none')
}

const reveal = (path: string) => {
  void api?.commands.reveal(path)
}
</script>

<template>
  <SettingsSection
    :title="t('settings.sections.commands.title')"
    :description="t('settings.sections.commands.description')"
  >
    <template #actions>
      <PButton variant="primary" @click="add">
        {{ t('settings.commands.add') }}
      </PButton>
    </template>

    <p class="text-xs text-foreground-secondary">{{ t('settings.commands.hint') }}</p>

    <PNote v-if="error" variant="error" :text="error" />

    <div class="flex flex-col gap-1">
      <p class="text-xs text-foreground-secondary">{{ t('settings.commands.builtin') }}</p>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="command in builtinCommands"
          :key="command.name"
          :label="`/${command.name}`"
          :description="t(`chat.builtin.${command.name}`)"
        >
          <template #default>
            <PToggle
              :model-value="isBuiltinEnabled(command.name)"
              @change="toggleBuiltin(command.name, $event)"
            />
          </template>
        </SettingRow>
      </div>
    </div>

    <div v-if="entries.length" class="flex flex-col gap-1">
      <p class="text-xs text-foreground-secondary">{{ t('settings.commands.imported') }}</p>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="entry in entries"
          :key="entry.path"
          :label="nameOf(entry)"
          :description="sourceMetaOf(entry.path)"
        >
          <template #default>
            <PToggle :model-value="entry.enabled" @change="toggle(entry.path, $event)" />

            <PButton
              icon
              size="xs"
              variant="ghost"
              :title="t('settings.commands.reveal')"
              :aria-label="t('settings.commands.reveal')"
              @click="reveal(entry.path)"
            >
              <ITablerFolderOpen />
            </PButton>

            <PButton
              icon
              size="xs"
              variant="ghost"
              class="text-red-900"
              :title="t('settings.commands.remove')"
              :aria-label="t('settings.commands.remove')"
              @click="remove(entry.path)"
            >
              <ITablerTrash />
            </PButton>
          </template>

          <template #note>
            <p class="text-xs break-all text-foreground-secondary">{{ entry.path }}</p>
          </template>
        </SettingRow>
      </div>
    </div>

    <div v-if="rows.length" class="flex flex-col gap-2">
      <PSearchInput
        v-model="query"
        :placeholder="t('settings.commands.search')"
        :aria-label="t('settings.commands.search')"
      />

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="row in filteredRows"
          :key="row.path"
          :label="`/${row.name}`"
          :description="row.description"
        >
          <template #badge>
            <PBadge variant="gray-subtle">{{ t(`chat.scope.${row.source}`) }}</PBadge>
          </template>
          <template #default>
            <PButton
              icon
              size="xs"
              variant="ghost"
              :title="t('settings.commands.reveal')"
              :aria-label="t('settings.commands.reveal')"
              @click="reveal(row.path)"
            >
              <ITablerFolderOpen />
            </PButton>
          </template>

          <template #note>
            <p class="text-xs break-all text-foreground-secondary">{{ row.path }}</p>
          </template>
        </SettingRow>

        <PNote v-if="!filteredRows.length" :text="t('settings.commands.noMatch')" />
      </div>
    </div>
  </SettingsSection>
</template>
