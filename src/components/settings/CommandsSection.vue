<script setup lang="ts">
import type { CommandRow, CommandSourceInfo } from '../../../shared/commands/commands.js'
import type { SettingsWorkspace } from '../../../shared/settings/workspaces.js'
import { computed, onMounted, ref, watch } from 'vue'
import ITablerRefresh from '~icons/tabler/refresh'
import { isBuiltinEnabled } from '../../composables/chat/builtin-commands.js'
import { containers } from '../../composables/chat/state.js'
import { usePathSources } from '../../composables/settings/use-path-sources.js'
import { appSettings, setSetting } from '../../composables/use-app-settings.js'
import { electronApi as api } from '../../ipc/electron-api.js'
import SettingRow from './SettingRow.vue'
import SettingsSection from './SettingsSection.vue'

/**
 * Two layers, like the skill list: the sources the user imported with their switches, and below them
 * every command the composer offers — imported and discovered alike — grouped by who gets it, the
 * ones every workspace gets first, then each workspace's own `.agents/commands`.
 */

const { t, te } = useI18n()

const { entries, paths, error, run, add, remove, toggle } = usePathSources(
  'commandSources',
  (client) => client.commands.pick(),
)

const info = ref<Record<string, CommandSourceInfo>>({})
const rows = ref<CommandRow[]>([])
const query = ref('')

/** Every saved workspace, since each one's `.agents/commands` is what the page has to list. */
const workspaces = computed<SettingsWorkspace[]>(() =>
  containers.value
    .filter((entry) => entry.kind !== 'default' && entry.roots.length > 0)
    // Spread: container roots come out of reactive state, and the IPC clone rejects proxies
    .map((entry) => ({
      id: entry.id,
      name: entry.name,
      roots: [...entry.roots].map((root) => root.path),
    })),
)

/** The built-ins are their own block above, with the switches; this list is everything else. */
const builtinRows = computed(() => rows.value.filter((row) => row.source === 'builtin'))
const listedRows = computed(() => rows.value.filter((row) => row.source !== 'builtin'))

/** A built-in keeps its translated description; the file's own is what a new one shows. */
const descriptionOf = (command: CommandRow) => {
  const key = `chat.builtin.${command.name}`

  return te(key) ? t(key) : command.description
}

const term = computed(() => query.value.trim().toLowerCase())

/**
 * One box filters the whole page, so a name found anywhere brings its row into view — including a
 * built-in, which has no path of its own, and a source, which is matched by the commands it holds.
 */
const builtinMatches = computed(() =>
  term.value
    ? builtinRows.value.filter((row) =>
        `${row.name} ${descriptionOf(row)}`.toLowerCase().includes(term.value),
      )
    : builtinRows.value,
)

const entryMatches = computed(() =>
  term.value
    ? entries.value.filter((entry) =>
        `${entry.path} ${(info.value[entry.path]?.names ?? []).join(' ')}`
          .toLowerCase()
          .includes(term.value),
      )
    : entries.value,
)

const filteredRows = computed(() =>
  term.value
    ? listedRows.value.filter((row) =>
        `${row.name} ${row.description} ${row.path}`.toLowerCase().includes(term.value),
      )
    : listedRows.value,
)

type CommandGroup = { key: string; title: string; rows: CommandRow[] }

const headingOf = (title: string, count: number) =>
  count > 1 ? t('settings.groupTitle', { title, count }) : title

/** Rows arrive grouped already — the shared ones first, then one block per workspace. */
const groups = computed<CommandGroup[]>(() => {
  const grouped = new Map<string, CommandGroup>()

  for (const row of filteredRows.value) {
    const key = row.workspace?.id ?? ''
    let group = grouped.get(key)

    if (!group) {
      group = { key, title: row.workspace?.name ?? t('settings.commands.shared'), rows: [] }
      grouped.set(key, group)
    }

    group.rows.push(row)
  }

  return [...grouped.values()].map((group) => ({
    ...group,
    title: headingOf(group.title, group.rows.length),
  }))
})

const noMatch = computed(
  () =>
    Boolean(term.value) &&
    !builtinMatches.value.length &&
    !entryMatches.value.length &&
    !filteredRows.value.length,
)

const refresh = () =>
  run(async () => {
    if (!api) {
      return
    }

    const [sourceRows, templateRows] = await Promise.all([
      api.commands.inspect(paths.value),
      api.commands.all(workspaces.value),
    ])

    info.value = Object.fromEntries(sourceRows.map((row) => [row.path, row]))
    rows.value = templateRows
  })

onMounted(refresh)
// Adding or removing a source changes what has to be loaded; a switch does too, since it changes
// which sources are enabled
watch(() => paths.value.join('\n'), refresh)
watch(() => entries.value.map((entry) => `${entry.path}:${entry.enabled}`).join('\n'), refresh)
// A saved workspace is another `.agents/commands` to read
watch(
  () => workspaces.value.map((entry) => `${entry.id}:${entry.roots.join(',')}`).join('\n'),
  refresh,
)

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

const nameOf = (path: string) => path.split(/[\\/]/).pop() ?? path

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
      <PButton
        icon
        :title="t('settings.refresh')"
        :aria-label="t('settings.refresh')"
        @click="refresh"
      >
        <ITablerRefresh />
      </PButton>

      <PButton variant="primary" @click="add">
        {{ t('settings.commands.add') }}
      </PButton>
    </template>

    <p class="text-xs text-foreground-secondary">{{ t('settings.commands.hint') }}</p>

    <PNote v-if="error" variant="error" :text="error" />

    <PSearchInput
      v-if="rows.length || entries.length"
      v-model="query"
      :placeholder="t('settings.commands.search')"
      :aria-label="t('settings.commands.search')"
    />

    <div v-if="builtinMatches.length" class="flex flex-col gap-1">
      <p class="text-xs text-foreground-secondary">{{ t('settings.commands.builtin') }}</p>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="command in builtinMatches"
          :key="command.name"
          :label="`/${command.name}`"
          :description="descriptionOf(command)"
          :label-class="
            isBuiltinEnabled(command.name) ? '' : 'line-through text-foreground-secondary'
          "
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

    <div v-if="entryMatches.length" class="flex flex-col gap-1">
      <p class="text-xs text-foreground-secondary">{{ t('settings.commands.imported') }}</p>

      <div class="divide-y rounded-lg border bg-background-100">
        <SettingRow
          v-for="entry in entryMatches"
          :key="entry.path"
          :label="nameOf(entry.path)"
          :label-class="entry.enabled ? '' : 'line-through text-foreground-secondary'"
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

    <div v-if="filteredRows.length" class="flex flex-col gap-4">
      <div v-for="group in groups" :key="group.key" class="flex flex-col gap-1">
        <p class="text-xs text-foreground-secondary">{{ group.title }}</p>

        <div class="divide-y rounded-lg border bg-background-100">
          <SettingRow
            v-for="row in group.rows"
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
        </div>
      </div>
    </div>

    <PNote v-if="noMatch" :text="t('settings.commands.noMatch')" />
  </SettingsSection>
</template>
